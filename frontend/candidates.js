const format=n=>n.toLocaleString('zh-TW',{maximumFractionDigits:2});
const signed=n=>(n>0?'+':'')+n.toFixed(2)+'%';
const zoneLabels={inside:'區間內',above:'高於區間',below:'低於區間'};
export function priceZone(item) {
  if(item.price>item.entryHigh)return 'above';
  if(item.price<item.entryLow)return 'below';
  return 'inside';
}

// Work in cents to avoid dropping a share through binary rounding.
export function sizeCandidate(item,{budget,maxLoss,unit},tick) {
  const cents=n=>Math.round(tick(n)*100);
  const entry=cents((item.entryLow+item.entryHigh)/2);
  const stop=cents(item.stop), risk=entry-stop;
  if(!(entry>0 && stop>0 && risk>0))return {note:'價位間距不足，無法估算風險。'};
  if(budget===Infinity && maxLoss===Infinity)return {note:'填寫預算或虧損上限即可估算股數。'};
  if(!(budget>0 && maxLoss>0))return {note:'請填寫正數金額或勾選不限。'};
  const byBudget=Math.floor(Math.round(budget*100)/entry);
  const byLoss=Math.floor(Math.round(maxLoss*100)/risk);
  const shares=Math.floor(Math.min(byBudget,byLoss)/unit)*unit;
  if(!Number.isSafeInteger(shares))return {note:'請核對金額。'};
  return {shares,entry:entry/100,invested:shares*entry/100,loss:shares*risk/100,
    gross1:shares*risk/100,gross2:shares*risk*2/100,target1:(entry+risk)/100,target2:(entry+2*risk)/100,
    note:shares?'':(byBudget<=byLoss?'預算':'虧損上限')+'不足以配置'+(unit===1000?'一張':'一股')+'。'};
}

export function resultList(rows,{query='',score=-2,market='',filter='',sort='score'},watched) {
  const term=query.trim().toLowerCase();
  const kept=rows.filter(row=>row.score>=score && (!market||row.market===market) &&
    (row.code+' '+row.name).toLowerCase().includes(term) &&
    (!filter || (filter==='watch'?watched(row.code):filter==='sized'?row.plan.shares>0:
      filter==='complete'?!row.scoreBreakdown.some(x=>x.missing):row.zone===filter)));
  const orders={
    score:(a,b)=>b.score-a.score,
    turnover:(a,b)=>b.turnover-a.turnover,
    momentum:(a,b)=>b.horizonReturn-a.horizonReturn,
    price:(a,b)=>a.price-b.price,
    distance:(a,b)=>a.zoneDistance-b.zoneDistance
  };
  return kept.sort(orders[sort]||orders.score);
}

export function createScreen(root,{esc,tick,watched,watch,trend,toast}) {
  const get=id=>root.querySelector('#sc'+id);
  let rows=[],page=1,days,selected=new Set(),opened=new Set(),byCode=new Map();
  const filters=['Query','Market','Score','Filter','Sort'];
  const buttons=(r)=>`<button type="button" data-watch="${esc(r.code)}" ${watched(r.code)?'disabled':''}>${watched(r.code)?'已自選':'＋ 自選'}</button>
    <button type="button" data-chart="${esc(r.code)}">技術分析</button>`;
  const money=n=>n==null?'—':'NT$ '+format(n);
  const level=n=>money(tick(n));
  function card(r,index) {
    const code=esc(r.code),plan=r.plan;
    const missing=r.scoreBreakdown.filter(x=>x.missing).length;
    const q=encodeURIComponent('"'+r.code+'" "'+r.name+'"');
    const signals=r.scoreBreakdown.filter(x=>x.points>0).length;
    const ratio=r.volumeRatio==null?'—':r.volumeRatio.toFixed(2)+' 倍';
    const stat=(title,value)=>`<div><dt>${title}</dt><dd>${value}</dd></div>`;
    return `<article class="sc-stock">
      <div class="sc-line">
        <label class="sc-pick"><input type="checkbox" data-pick="${code}" aria-label="比較 ${code}" ${selected.has(r.code)?'checked':''}>${index}</label>
        <div class="sc-name"><strong>${code} ${esc(r.name)}</strong><small>${esc(r.market)} · ${esc(r.date)}</small></div>
        <div class="sc-price"><strong>${format(r.price)}</strong><small class="${r.horizonReturn>=0?'positive':'negative'}">${days} 日 ${signed(r.horizonReturn)}</small></div>
        <div class="sc-mark"><strong>${r.score} <small>/ 7</small></strong><small>${missing?missing+' 項缺資料':signals+' 項加分'}</small></div>
        <div class="sc-zone"><b class="sc-${r.zone}">${zoneLabels[r.zone]}</b><small>${format(tick(r.entryLow))} – ${format(tick(r.entryHigh))}</small></div>
        <div class="sc-qty"><strong>${plan.shares==null?'—':format(plan.shares)+' 股'}</strong><small>${plan.shares?'估損 '+format(plan.loss):plan.shares===0?'額度不足':'未試算'}</small></div>
        <button type="button" class="sc-toggle" data-open="${code}" aria-expanded="${opened.has(r.code)}" aria-controls="sc-info-${code}">${opened.has(r.code)?'收合 −':'明細 ＋'}</button>
      </div>
      <div id="sc-info-${code}" class="sc-info" ${opened.has(r.code)?'':'hidden'}>
        <div class="sc-summary"><b>${esc(r.priorityLabel)}</b>　${esc(r.status)}。${r.rsi>=75?'RSI 過熱，已扣 2 分。':''}</div>
        <div class="sc-two">
          <div><h4>評分明細 · 分數不代表勝率</h4><dl class="sc-points">
          ${r.scoreBreakdown.map(x=>stat(esc(x.label),x.missing?'缺資料':x.points>0?'+'+x.points:String(x.points))).join('')}
          </dl><small>RSI ${r.rsi==null?'—':r.rsi.toFixed(1)}　量比 ${ratio}　成交值 ${money(r.turnover)}</small></div>
          <div><h4>單檔試算 · 以觀察區中點估算</h4><dl class="sc-points">
          ${stat('假設均價',level((r.entryLow+r.entryHigh)/2))}
          ${stat('失效價',level(r.stop))}
          ${stat('估算投入',money(plan.invested))}
          ${stat('觸及失效價估損',money(plan.loss))}
          ${stat('1R 價位 / 毛利',level(plan.target1??r.target1)+' / '+money(plan.gross1))}
          ${stat('2R 價位 / 毛利',level(plan.target2??r.target2)+' / '+money(plan.gross2))}
          </dl><small>${plan.note||'1R 為假設均價與失效價的價差。試算未含費稅與滑價。'}</small></div>
        </div>
        <div class="sc-tools">${buttons(r)}
          <a target="_blank" rel="noopener noreferrer" href="https://news.google.com/search?q=${q}&hl=zh-TW&gl=TW">相關新聞 ↗</a>
          <a target="_blank" rel="noopener noreferrer" href="https://mops.twse.com.tw/mops/web/t05st01?TYPEK=all&co_id=${encodeURIComponent(r.code)}">公司公告 ↗</a>
        </div>
      </div></article>`;
  }
  function comparison(){
    const items=[...selected].map(code=>byCode.get(code)).filter(Boolean);
    const el=get('Compare');
    if(!items.length){el.hidden=true;el.replaceChildren();return}
    const fields=[
      ['條件分數',r=>r.score+' / 7'],['收盤價',r=>format(r.price)],
      [days+' 日漲跌',r=>signed(r.horizonReturn)],['觀察區',r=>format(tick(r.entryLow))+' – '+format(tick(r.entryHigh))],
      ['位置',r=>zoneLabels[r.zone]],['RSI',r=>r.rsi?.toFixed(1)??'—'],
      ['量比',r=>r.volumeRatio==null?'—':r.volumeRatio.toFixed(2)+' 倍'],
      ['估算股數',r=>r.plan.shares==null?'—':format(r.plan.shares)],
      ['失效價估損',r=>money(r.plan.loss)],['資料日期',r=>esc(r.date)]];
    el.hidden=false;
    el.innerHTML=`<div class="sc-tools"><strong>並排比較 · ${items.length} / 3</strong><button type="button" data-clear>清除比較</button></div>
      <div class="sc-x"><table aria-label="候選股比較"><thead><tr><th>指標</th>${items.map(r=>`<th><button type="button" data-drop="${esc(r.code)}" aria-label="移除 ${esc(r.code)}">${esc(r.code+' '+r.name)} ×</button></th>`).join('')}</tr></thead>
      <tbody>${fields.map(([key,render])=>`<tr><th scope="row">${key}</th>${items.map(r=>'<td>'+render(r)+'</td>').join('')}</tr>`).join('')}</tbody></table></div>`;
  }
  function draw(requested=page) {
    if(!get('List'))return;
    const list=resultList(rows,{query:get('Query').value,market:get('Market').value,score:Number(get('Score').value),
      filter:get('Filter').value,sort:get('Sort').value},watched);
    const count=Math.ceil(list.length/10);
    page=Math.max(1,Math.min(count,requested));
    const offset=(page-1)*10;
    get('Count').textContent=`符合 ${list.length} / ${rows.length} 檔 · 勾選最多 3 檔比較`+(count>1?` · 第 ${page} / ${count} 頁`:'');
    comparison();
    get('List').innerHTML=list.length?`<div class="sc-line sc-head" aria-hidden="true">
      <span>比較</span><span>代號 / 名稱</span><span>收盤價</span><span>評分</span><span>觀察區</span><span>估算部位</span><span></span></div>`+
      list.slice(offset,offset+10).map((r,i)=>card(r,offset+i+1)).join(''):
      '<p>沒有符合條件的股票。可清除結果篩選，保留原本的市場掃描。</p>';
    const pages=new Set([1,page-1,page,page+1,count]);
    const btn=(n,label,disabled=false)=>`<button type="button" data-page="${n}" ${disabled?'disabled':''} ${n===page?'aria-current="page"':''}>${label}</button>`;
    let prev=0;
    get('Pages').innerHTML=count<=1?'':btn(page-1,'上一頁',page===1)+
      [...pages].filter(n=>n>=1&&n<=count).sort((a,b)=>a-b).map(n=>{
        const gap=n-prev>1?' … ':'';prev=n;return gap+btn(n,n);
      }).join('')+btn(page+1,'下一頁',page===count);
  }
  function updatePlans(sizing){
    for(const row of rows)row.plan=sizeCandidate(row,sizing,tick);
    draw();
  }
  function show(data,sizing){
    days=data.horizon;
    selected.clear();opened.clear();page=1;
    rows=data.candidates.map(r=>({...r,code:String(r.code),zone:priceZone(r),scoreBreakdown:r.scoreBreakdown||[]}));
    byCode=new Map(rows.map(r=>[r.code,r]));
    if(!rows.length){
      root.innerHTML='<p>'+esc(data.message||'本次沒有可評分的日 K，請查看上方的資料狀態。')+'</p>';
      return;
    }
    root.innerHTML=`<div class="sc-tools sc-filters">
      <input id="scQuery" type="search" placeholder="代號或名稱" aria-label="搜尋評分結果">
      <select id="scMarket" aria-label="市場"><option value="">上市及上櫃</option><option>上市</option><option>上櫃</option></select>
      <select id="scScore" aria-label="最低評分"><option value="-2">全部分數</option>${[7,6,5,4,3,2,1,0].map(n=>`<option value="${n}">${n} 分以上</option>`).join('')}</select>
      <select id="scFilter" aria-label="篩選狀態"><option value="">全部狀態</option><option value="inside">在觀察區內</option><option value="above">高於觀察區</option><option value="below">低於觀察區</option><option value="sized">額度內可配置</option><option value="complete">評分資料完整</option><option value="watch">僅看自選</option></select>
      <select id="scSort" aria-label="排序"><option value="score">分數優先</option><option value="distance">最靠近區間中點</option><option value="turnover">成交值最高</option><option value="momentum">區間漲幅最高</option><option value="price">股價最低</option></select>
      <button type="button" data-reset>清除篩選</button></div>
      <div id="scCount" role="status"></div><div id="scCompare" hidden></div>
      <div id="scList" tabindex="-1"></div><nav aria-label="候選股分頁" id="scPages" class="sc-tools"></nav>`;
    for(const id of filters)get(id).addEventListener(id==='Query'?'input':'change',()=>draw(1));
    updatePlans(sizing);
  }
  root.addEventListener('change',event=>{
    const el=event.target,code=el.dataset.pick;
    if(!code)return;
    if(el.checked && selected.size>=3){el.checked=false;return toast('最多比較 3 檔，請先移除一檔。')}
    if(el.checked)selected.add(code);else selected.delete(code);
    comparison();
  });
  root.addEventListener('click',event=>{
    const button=event.target.closest('button');
    if(!button||button.disabled)return;
    const d=button.dataset;
    if(d.page){
      draw(Number(d.page));get('List').focus({preventScroll:true});get('List').scrollIntoView({block:'start'});
    }else if('reset' in d){
      for(const id of filters){const el=get(id);if(id==='Query')el.value='';else el.selectedIndex=0}
      draw(1);
    }else if(d.drop || 'clear' in d){
      if(d.drop)selected.delete(d.drop);else selected.clear();
      draw();
    }else if(d.open){
      const el=root.querySelector('#sc-info-'+d.open);
      if(el.hidden)opened.add(d.open);else opened.delete(d.open);
      el.hidden=!el.hidden;button.textContent=el.hidden?'明細 ＋':'收合 −';
      button.setAttribute('aria-expanded',String(!el.hidden));
    }else if(d.watch){watch(d.watch);draw()}
    else if(d.chart)trend(d.chart);
  });
  function progress(data){
    const leaders=data.leaders||[];
    root.innerHTML=`<progress max="${data.total}" value="${data.scanned}" aria-label="掃描進度"></progress>
      ${leaders.length?'<b>掃描中暫排前五 · 排名仍會變動</b>'+leaders.map(r=>`<div class="sc-leader"><span>${esc(r.code)} ${esc(r.name)}</span><span>${esc(r.date)}</span><b>${r.score} / 7</b></div>`).join(''):''}`;
  }
  function clear(){selected.clear();opened.clear();rows=[];byCode.clear();root.replaceChildren()}
  return {show,progress,clear,updatePlans,draw};
}
