import {dividendSymbol} from './cash-dividends.js?v=20261128d';
import {taipeiDay} from './wealth-math.js?v=20261222a';

const fail = message => { throw Error(message); };
const decimal = value => typeof value === 'string' && /^\d{1,12}(?:\.\d{1,8})?$/.test(value) ? Number(value) : null;
const security = row => {
  if (typeof row?.code !== 'string' || !/^[0-9]{4,6}[A-Z]?$/.test(row.code)) fail('證券代號格式錯誤。');
  if (row.name != null && (typeof row.name !== 'string' || /[\x00-\x1F]/.test(row.name) || row.name.length > 60)) fail('證券名稱格式錯誤。');
  return (row.code+' '+(row.name || '')).trim();
};
const count = (rows,key) => {
  const m=new Map();
  for(const row of rows)m.set(key(row),(m.get(key(row))||0)+1);
  return m;
};

// Never copy a broker response or an unreviewed field into the account.
export function pscReview(file, book, now=Date.now()) {
  if(file?.schema!=='duangu.psc.1' || !['Test','Live'].includes(file.environment) ||
      !Array.isArray(file.positions) || !Array.isArray(file.trades) || file.positions.length+file.trades.length>5000 ||
      typeof file.date!=='string' || !/^\d{8}$/.test(file.date) || typeof file.captured!=='string' || !Number.isFinite(Date.parse(file.captured)))
    fail('請選擇端股 Windows 讀取程式產生的完整預覽檔。');
  const date=file.date.replace(/^(\d{4})(\d{2})(\d{2})$/,'$1-$2-$3');
  const age=now-Date.parse(file.captured);
  const lock=file.environment==='Test'?'測試環境，只能預覽。':
    date!==taipeiDay(now)||age<0||age>15*60000||taipeiDay(Date.parse(file.captured))!==date?'資料已過期或時間不符，請重新查詢。':'';
  const quantities=count(file.positions,r=>r?.code);
  const positions=file.positions.map((row,i)=>{
    const stock=security(row), shares=decimal(row.shares), cost=decimal(row.cost);
    const prior=book.holdings.filter(h=>(h.market||'tw')==='tw' && dividendSymbol(h.symbol||h.name)===row.code);
    const old=prior[0];
    let reason='';
    if(row.credit!==false || !['0','1','2'].includes(row.session))reason='非一般現股或信用部位待核對';
    else if(quantities.get(row.code)>1 || prior.length>1)reason='多筆同代號，請先核對';
    else if(!Number.isSafeInteger(shares) || shares<=0)reason='股數待核對，不自動刪股';
    else if(book.brokerChecks?.[row.code]?.date>date)reason='已有較新對帳紀錄';
    else if(old && Number(old.shares)===shares && Number(old.cost)===cost)reason='與帳本相符';
    return {id:'p'+i,code:row.code,stock,shares,cost,reason,old};
  });
  const fillKey=row=>JSON.stringify([row.code,row.fill]);
  const fills=count(file.trades,fillKey);
  const trades=file.trades.map((row,i)=>{
    const stock=security(row), price=decimal(row.price), raw=decimal(row.qty), amount=decimal(row.amount);
    const fees=decimal(row.fees), tax=decimal(row.tax);
    const type=row.side==='1'?'buy':row.side==='2'?'sell':'';
    // The documented quantity may be lots or shares, or even the original order quantity.
    // Accept only a unique quantity corroborated by execution consideration.
    const units=row.session==='1'?[1]:[1,1000];
    const options=units.map(n=>n*raw).filter(q=>Number.isSafeInteger(raw)&&Number.isSafeInteger(q)&&q>0&&
      (row.session==='1'?q<1000:q%1000===0)&&price>0&&amount>0&&Math.abs(q*price-amount)<0.005);
    const shares=options.length===1?options[0]:null;
    let reason='';
    if(row.date!==file.date || typeof row.time!=='string' || !/^(?:[01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(row.time))reason='日期或時間異常';
    else if(!type || row.kind!=='0' || !['0','1','2'].includes(row.session))reason='非一般現股';
    else if(!shares||fees===null||tax===null)reason='成交單位、價金或費稅待核對';
    else if(typeof row.fill!=='string'||!row.fill.trim()||fills.get(fillKey(row))>1)reason='交易編號重複或缺漏';
    else if(book.transactions.some(t=>t.date===date && t.type===type && (dividendSymbol(t.stock)===row.code ||
      (!dividendSymbol(t.stock) && row.name && t.stock.trim()===row.name)) && Number(t.price)===price && Number(t.shares)===shares))
      reason='帳本已有相同成交，請核對';
    return {id:'t'+i,code:row.code,stock,time:row.time,type,price,shares,fees,tax,reason};
  });
  return {positions,trades,lock,date};
}

export function applyPsc(file, book, selections, quote, now=Date.now()) {
  const {positions,trades,lock,date}=pscReview(file,book,now);
  if(lock)fail(lock);
  if(!selections.length)fail('請先勾選要同步的資料。');
  const next={holdings:[...book.holdings],transactions:[...book.transactions],brokerChecks:{...book.brokerChecks}};
  const seen=new Set();
  const rows=new Map([...positions,...trades].map(r=>[r.id,r]));
  for(const selection of selections){
    const row=rows.get(selection.id);
    if(!row||row.reason||seen.has(row.id))fail('對帳條件已變更，請重新核對。');
    seen.add(row.id);
    const {stock,shares,code}=row;
    if(row.id.startsWith('p')){
      const cost=decimal(selection.cost);
      if(!(cost>0))fail('請為 '+code+' 核對每股平均成本。');
      const price=Number(quote(code)?.price || row.old?.price);
      if(!Number.isFinite(price)||price<=0)fail(code+' 缺少價格，請先更新行情。');
      const prior=row.old;
      const position={...(prior || {id:crypto.randomUUID(),market:'tw',currency:'TWD',targetWeight:0,name:stock}),
        symbol:code,shares,cost,price,updated:date};
      if(prior)next.holdings[next.holdings.indexOf(prior)]=position;
      else next.holdings.push(position);
      next.brokerChecks[code]={date,shares,cost,name:position.name};
    }else{
      const {type,price,fees,tax,time}=row;
      next.transactions.push({id:crypto.randomUUID(),stock,date,shares,type,price,fees,tax,
        note:'統一證券 '+time.replace(/(..)(..)(..)/,'$1:$2:$3')+' · 僅存紀錄',recordOnly:true,realizedPnl:null});
    }
  }
  return next;
}
