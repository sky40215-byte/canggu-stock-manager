import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';
import {taipeiDay, twCode, stockKey, wealthSnapshot} from '../../../frontend/wealth-math.js';
import {dividendStocks, eligibleDividendShares, recordedDividend, normalizeCashDividends, dividendDate} from '../../../frontend/cash-dividends.js';

const site = 'https://canggu-stock-manager.onrender.com';
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {auth:{persistSession:false,autoRefreshToken:false}});
const headers = {'Access-Control-Allow-Origin':site,'Access-Control-Allow-Headers':'authorization, apikey, x-client-info, content-type','Access-Control-Allow-Methods':'POST, OPTIONS','Cache-Control':'no-store'};
const reply = (data, status=200) => Response.json(data,{status,headers});
async function rows(q) {
  const {error,data}=await q;
  if(error) throw new Error('Database operation failed '+error.code);
  return data;
}
async function keys(){
  let row=await rows(db.from('portfolio_service').select('vapid').single());
  if(!row.vapid){
    await rows(db.from('portfolio_service').update({vapid:webpush.generateVAPIDKeys()}).eq('id',true).is('vapid',null));
    row=await rows(db.from('portfolio_service').select('vapid').single());
  }
  return row.vapid;
}
function validEndpoint(endpoint){
  try {
    const u=new URL(endpoint);
    return endpoint.length<1800 && u.protocol==='https:' && !u.port && !u.username && !u.password &&
      /^(fcm\.googleapis\.com|(?:[a-z0-9-]+\.)*push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)*push\.apple\.com|(?:[a-z0-9-]+\.)*notify\.windows\.com)$/.test(u.hostname);
  }catch{return false}
}
async function push(endpoint){
  if(!validEndpoint(endpoint))return false;
  const vapid=await keys();
  const request=webpush.generateRequestDetails({endpoint},null,{TTL:3600,vapidDetails:{subject:site,...vapid}});
  const res=await fetch(endpoint,{method:'POST',headers:request.headers,redirect:'error',signal:AbortSignal.timeout(8000)});
  if([404,410].includes(res.status)) await rows(db.from('portfolio_devices').delete().eq('endpoint',endpoint));
  return res.ok;
}
async function marketData(accounts, includeDividends){
  const tw=new Set<string>(), foreign=new Map();
  const checkDividends=new Set<string>();
  for(const {data:d} of accounts){
    for(const h of d.holdings||[]){
      if(!h.market || h.market==='tw')tw.add(twCode(h));
      else foreign.set(stockKey(h),{market:h.market,symbol:h.symbol,exchange:h.exchange,micCode:h.micCode});
    }
    for(const a of d.alerts||[]) if(a.active)tw.add(twCode({name:a.stock}));
    if(includeDividends)for(const code of dividendStocks(d,taipeiDay()).keys()){
      tw.add(code);checkDividends.add(code);
    }
  }
  tw.delete('');
  if(!tw.size && !foreign.size)return {};
  const payload={tw:[...tw],foreign:[...foreign.values()],includeDividends};
  await rows(db.from('portfolio_jobs').delete().lt('expires_at',new Date().toISOString()));
  const {id}=await rows(db.from('portfolio_jobs').insert({payload}).select('id').single());
  const res=await fetch(site+'/api/scheduled-prices',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket:id}),signal:AbortSignal.timeout(95000),redirect:'error'});
  if(!res.ok)throw new Error('Market service '+res.status);
  const result=await res.json();
  // A failed quote or dividend request must not discard the other results.
  result.dividends ??= {};
  const missing=[...checkDividends].filter(code=>!Array.isArray(result.dividends[code]));
  const deadline=Date.now()+20000;
  for(let i=0;i<missing.length && Date.now()<deadline;i+=4){
    await Promise.allSettled(missing.slice(i,i+4).map(async code=>{
      const query=new URLSearchParams({dataset:'TaiwanStockDividend',data_id:code,start_date:dividendDate(-540)});
      const response=await fetch('https://api.finmindtrade.com/api/v4/data?'+query,{signal:AbortSignal.timeout(7000),redirect:'error'});
      if(!response.ok)return;
      const payload=await response.json();
      if(payload.status===200 && Array.isArray(payload.data))result.dividends[code]=normalizeCashDividends(code,payload.data);
    }));
  }
  return result;
}
async function record(user_id,d,market,day,devices){
  const getQuote=h=>market.prices?.[stockKey(h)];
  const point=wealthSnapshot(d,day,getQuote,market.rates);
  if(point.nav!=null && (point.lines.length || point.account)){
    await rows(db.from('portfolio_daily').upsert({user_id,day,snapshot:point}));
  }
  const events=new Map();
  function add(kind,key,note){events.set(kind+':'+key,{user_id,event_key:kind+':'+key,note,day})}
  if(point.issues.length)add('status',day+':prices','本次估值缺少行情或匯率，未更新資產快照。請檢查 '+point.issues.slice(0,5).join('、'));
  for(const a of d.alerts || []){
    const q=getQuote({name:a.stock});
    if(a.active && q?.price>0 && q.date>=a.createdAt && q.date<=day && Date.parse(day)-Date.parse(q.date)<=7*86400000 && (a.direction==='above'? q.price>=a.target : q.price<=a.target))
      add('price',a.id,a.stock+' 收盤 '+q.price+' 元，已達設定條件（'+q.date+'）');
    if(!a.active && a.triggeredAt===day) add('price',a.id,a.stock+' 已達價格條件');
  }
  const unavailable=[];
  for(const [code,name] of dividendStocks(d,day)){
    if(!Array.isArray(market.dividends?.[code])) unavailable.push(code);
    for(const e of market.dividends?.[code] || []){
      if(!e.paymentDate || e.paymentDate>day || Date.parse(day)-Date.parse(e.paymentDate)>7*86400000 || recordedDividend(d.transactions,e,name))continue;
      if(eligibleDividendShares(d,e,name,day).shares!==0)add('dividend',e.key,code+' 公告發放日 '+e.paymentDate+'，請核對入款及除息股數');
    }
  }
  if(unavailable.length)add('status',day+':dividends','本次無法核對 '+unavailable.slice(0,8).join('、')+' 等共 '+unavailable.length+' 檔配息公告，請稍後到「交易與股利」重查。');
  if(point.nav!=null && point.invested>0 && point.lines.length){
    const threshold=Number(d.settings?.riskPercent || 40);
    for(const l of point.lines)if(l.value/point.invested*100>=threshold)
      add('risk',day+':'+l.key,l.name+' 約占持股市值 '+(100*l.value/point.invested).toFixed(1)+'%，已達 '+threshold+'% 提醒門檻');
  }
  for(const row of d.journal||[])if(!row.done && row.reviewDate===day)add('review',row.id,'今天回顧「'+String(row.title).slice(0,80)+'」');
  if(!events.size)return 0;
  const added=await rows(db.from('portfolio_notices').upsert([...events.values()],{onConflict:'user_id,event_key',ignoreDuplicates:true}).select('event_key'));
  for(const device of devices)if(added.some(e=>device.categories.includes(e.event_key.split(':')[0]))){
    try{if(!await push(device.endpoint))console.warn('Delivery failed')}catch{console.warn('Push provider unavailable')}
  }
  return added.length;
}
async function run(){
  const day=taipeiDay();
  const accounts=await rows(db.from('portfolio_data').select('user_id,data').eq('data->>dailyEnabled','true'));
  const devices=await rows(db.from('portfolio_devices').select('user_id,endpoint,categories'));
  const data=await marketData(accounts, true);
  let failed=0, notices=0;
  for(const {user_id,data:d} of accounts){
    try{notices+=await record(user_id,d,data,day,devices.filter(r=>r.user_id===user_id))}catch{failed++}
  }
  return reply({accounts:accounts.length,failed,notices,prices:Object.keys(data.prices||{}).length},failed?500:200);
}
Deno.serve(async req=>{
  if(req.method==='OPTIONS')return new Response(null,{headers});
  if(req.method!=='POST')return reply({},405);
  try{
    const body=await req.json();
    if(body.action==='run'){
      const credential=req.headers.get('x-schedule');
      if(!credential || !await rows(db.rpc('duangu_check_schedule',{credential})))return reply({},401);
      if(body.probe===true){
        const sample={holdings:[{symbol:'2330',name:'2330',shares:1}],transactions:[],alerts:[]};
        const data=await marketData([{data:sample}],true);
        const point=wealthSnapshot(sample,taipeiDay(),h=>data.prices?.[stockKey(h)]);
        const check=webpush.generateRequestDetails({endpoint:'https://fcm.googleapis.com/fcm/send/test'},null,{vapidDetails:{subject:site,...await keys()}});
        return reply({quoteDate:point.lines[0]?.date,complete:point.nav!=null,dividendCount:data.dividends?.['2330']?.length??null,pushSigned:!!check.headers.Authorization});
      }
      return await run();
    }
    if(body.action==='redeem'){
      if(!/^[a-f0-9-]{36}$/.test(body.ticket))return reply({},400);
      const job=await rows(db.from('portfolio_jobs').delete().eq('id',body.ticket).gt('expires_at',new Date().toISOString()).select('payload').maybeSingle());
      return job?reply(job.payload):reply({},403);
    }
    if(body.action==='key')return reply({key:(await keys()).publicKey});
    const token=req.headers.get('authorization')?.replace(/^Bearer /i,'');
    if(!token)return reply({},401);
    const {data:{user}}=await db.auth.getUser(token);
    if(!user)return reply({},401);
    const endpoint=body.endpoint;
    if(!validEndpoint(endpoint))return reply({error:'此裝置的推播服務不支援'},400);
    const mine=()=>db.from('portfolio_devices').select('categories,created_at').eq('endpoint',endpoint).eq('user_id',user.id).maybeSingle();
    if(body.action==='disable'){
      await rows(db.from('portfolio_devices').delete().eq('endpoint',endpoint).eq('user_id',user.id));
      return reply({ok:true});
    }
    if(body.action==='status')return reply({categories:(await rows(mine()))?.categories||[]});
    if(body.action==='subscribe'){
      const categories=['price','dividend','risk','review'].filter(k=>body.categories?.includes(k));
      if(!categories.length)return reply({},400);
      await rows(db.from('portfolio_devices').upsert({user_id:user.id,endpoint,categories}));
      return reply({ok:true});
    }
    if(body.action==='test' && await rows(mine())){
      return reply({ok:await push(endpoint)});
    }
    return reply({},400);
  } catch(err){console.error('Daily service error',err.name);return reply({error:'服務暫時無法使用'},503)}
});
