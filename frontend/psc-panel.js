import {pscReview,applyPsc} from './psc-review.js?v=psc1';

export function mountPsc(root,{book,quote,esc,owner,save}){
  root.innerHTML=`<div class="section-heading"><div><h2>統一證券對帳</h2>
    <p>Windows 讀取程式查詢庫存與當日成交。先在本機比對，逐筆確認後才寫入帳本。</p></div>
    <a href="#wealth">資產與現金 ↗</a></div>
    <div class="personal-grid metrics"><div><small>庫存與當日成交</small><strong id="pscConnection">等待預覽檔</strong></div>
    <div><small>交割帳戶現金</small><strong>尚未接通</strong></div><div><small>交割款</small><strong>尚未接通</strong></div></div>
    <details class="desk-panel"><summary>首次使用與申請方式</summary>
    <p>向統一證券營業員申請 API，索取測試環境、嘉實元件、TradeDAS 和附加帳務規格。請確認成本、成交單位、餘額與交割款欄位。帳密僅在本機程式輸入。</p>
    <p><a href="https://www.pscnet.com.tw/pscnetStock/menuFunction.do?function_id=02_function_37&main_id=3804ce433b000000f7bbe088ac19ce76&sub_id=38a8a25e550000000dc48c0c223267c3" target="_blank" rel="noopener noreferrer">查看統一 API 申請流程 ↗</a></p>
    <p>安裝後在專案資料夾的 Windows PowerShell 執行以下指令測試。正式環境需另獲核准。</p>
    <code style="overflow-wrap:anywhere">.\\scripts\\psc-readonly.ps1 -Mode Watch -Environment Test</code>
    <p>選取程式顯示的 JSON 檔案。讀取程式每 5 分鐘查詢一次。Chrome 或 Edge 支援追蹤檔案，其他瀏覽器請重新選檔。離開後請刪除不需要的本機預覽檔。</p></details>
    <div class="personal-toolbar"><div><button id="pscChoose" type="button" class="primary-button">選擇本機預覽檔</button>
    <input id="pscFile" type="file" accept=".json" hidden>
    <button id="pscWatch" type="button" class="secondary-button" hidden>選檔並持續追蹤</button>
    <button id="pscExample" type="button" class="secondary-button">試看範例</button></div>
    <button id="pscClear" type="button" class="secondary-button" hidden>停止追蹤並清除預覽</button></div>
    <p id="pscState" role="status" class="personal-muted"></p><div id="pscRows"></div>
    <div id="pscActions" hidden><p>庫存會更新同代號的台股，請確認是同一帳戶，並核對股數與每股均價。未勾選的部位保持原樣。</p>
    <p>成交只存紀錄，不再加減持股或現金。已實現損益與交割金額仍須另行核對。</p>
    <button id="pscSave" type="button" class="primary-button" disabled>確認選取項目</button></div>
    <p id="pscResult" role="status"></p>`;
  const get=id=>root.querySelector('#psc'+id);
  const status=msg=>{get('State').textContent=msg};
  const report=msg=>{get('Result').textContent=msg};
  const label=n=>n==null?'待核對':Number(n).toLocaleString('zh-TW',{maximumFractionDigits:8});
  const table=(headers,rows)=>rows.length?`<div class="personal-scroll"><table class="personal-table"><thead><tr>${headers.map(h=>'<th>'+h+'</th>').join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`:'<p>本次查無資料。</p>';
  let file=null, handle=null, scope=null, fingerprint='', generation=0, reading=false, saving=false;
  const signature=()=>JSON.stringify([book().holdings,book().transactions,book().brokerChecks]);
  const selected=()=>[...get('Rows').querySelectorAll('input[type=checkbox]:checked')].map(el=>({
    id:el.value,cost:el.closest('tr').querySelector('input[type=number]')?.value
  }));
  function reset(){
    generation++; file=handle=scope=null;fingerprint='';
    get('File').value='';get('Rows').replaceChildren();get('Clear').hidden=get('Actions').hidden=true;
    get('Connection').textContent='等待預覽檔';status('');report('');
  }
  function update(){
    const n=selected().length;
    get('Save').disabled=!n||saving;
    get('Save').textContent='確認 '+n+' 筆並'+(owner()?'同步到雲端帳本':'寫入本機帳本');
  }
  function preview(data){
    const review=pscReview(data,book()), {lock,positions,trades}=review;
    file=data;scope=owner();fingerprint=signature();
    get('Clear').hidden=false;
    get('Connection').textContent=lock?(data.environment==='Test'?'範例或測試':'已過期'):'待核對';
    status([lock,'查詢時間 '+new Date(data.captured).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'}),handle?'每 30 秒檢查檔案':'單次預覽'].filter(Boolean).join(' · '));
    const pick=r=>r.reason?esc(r.reason):lock?'僅供預覽':`<input type="checkbox" value="${r.id}" aria-label="選取 ${esc(r.code)} ${r.id.startsWith('p')?'庫存':'成交'}第 ${+r.id.slice(1)+1} 筆">`;
    const inventory=positions.map(r=>`<tr><td>${esc(r.stock)}</td><td>${label(r.old?.shares)}</td><td>${label(r.shares)}</td><td>${label(r.cost)}</td>
      <td>${lock||r.reason?'—':`<input type="number" style="width:110px" min="0" step="any" placeholder="填入均價" aria-label="${r.code} 每股成本">`}</td><td>${pick(r)}</td></tr>`);
    const fills=trades.map(r=>`<tr><td>${esc(r.stock)}</td><td>${esc(String(r.time).replace(/(..)(..)(..)/,'$1:$2:$3'))}</td>
      <td>${r.type==='buy'?'買進':r.type==='sell'?'賣出':'—'}</td><td>${label(r.shares)}</td><td>${label(r.price)}</td><td>${label(r.fees)} / ${label(r.tax)}</td><td>${pick(r)}</td></tr>`);
    get('Rows').innerHTML=`<h3>現股庫存 · ${positions.length} 筆</h3><p class="personal-muted">券商成本的單位需核對，請以 e 指發的每股成本為準。庫存未列出的股票不會刪除。</p>`+
      table(['股票','帳本股數','券商股數','券商成本原值','確認均價','對帳'],inventory)+
      `<h3>當日成交 · ${trades.length} 筆</h3>`+table(['股票','時間','方向','股數','成交價','手續費 / 稅','對帳'],fills);
    get('Actions').hidden=!!lock;update();
  }
  async function read(source,ticket){
    if(reading||saving)return;
    reading=true;
    try{
      const blob=source.getFile?await source.getFile():source;
      if(ticket!==generation)return;
      if(blob.size>4*1024*1024)throw Error();
      const next=JSON.parse(await blob.text());
      if(ticket!==generation)return;
      if(file && JSON.stringify(file)===JSON.stringify(next) && signature()===fingerprint &&
         (!pscReview(file,book()).lock||get('Actions').hidden))return;
      const changed=!!file;
      preview(next);
      if(changed)report('檔案或帳本已更新，請重新核對。');
    }catch{
      if(ticket===generation){reset();status('讀取失敗，請確認檔案格式及讀取權限後重新選擇。')}
    }finally{reading=false}
  }
  let pickerTicket;
  get('Choose').onclick=()=>{
    if(reading||saving)return;
    reset();pickerTicket=generation;get('File').click();
  };
  get('Watch').hidden=!window.showOpenFilePicker;
  get('Watch').onclick=async()=>{
    if(reading||saving)return;
    reset();
    const ticket=generation;
    try{
      const [picked]=await window.showOpenFilePicker({types:[{description:'端股券商預覽',accept:{'application/json':['.json']}}]});
      if(ticket===generation){handle=picked;await read(handle,ticket)}
    }catch(e){if(ticket===generation&&e.name!=='AbortError')status('無法持續追蹤，請改用「選擇本機預覽檔」。')}
  };
  get('File').onchange=e=>{if(pickerTicket===generation&&e.target.files[0])void read(e.target.files[0],generation)};
  get('Clear').onclick=reset;
  get('Example').onclick=()=>{
    if(saving)return;
    reset();
    preview({schema:'duangu.psc.1',environment:'Test',date:'20250102',captured:'2025-01-02T05:30:00Z',
      positions:[{code:'2330',name:'範例',shares:'100',cost:'95',session:'0',credit:false}],
      trades:[{code:'2330',name:'範例',date:'20250102',time:'095200',session:'1',side:'1',kind:'0',price:'95',qty:'100',amount:'9500',fees:'10',tax:'0',fill:'123'}]});
  };
  get('Rows').onchange=update;
  get('Save').onclick=async()=>{
    if(!file||saving||reading||scope!==owner())return;
    if(signature()!==fingerprint){preview(file);return report('帳本已更新，請重新核對。')}
    const items=selected();
    const ticket=generation;
    saving=true;update();
    try{
      if(handle && JSON.stringify(JSON.parse(await (await handle.getFile()).text()))!==JSON.stringify(file)){
        reset();return status('預覽檔已更新，請重新選取並核對。');
      }
      if(ticket!==generation||scope!==owner()||signature()!==fingerprint)return report('帳本已變動，請重新核對。');
      applyPsc(file,book(),items,quote);
      const target=scope?'目前登入的端股雲端帳本':'此裝置的本機帳本';
      const n=items.filter(i=>i.id.startsWith('p')).length;
      if(!confirm(`確認將 ${n} 筆庫存與 ${items.length-n} 筆成交寫入${target}？同代號的台股股數、均價會更新。成交只存紀錄，不調整現金。`))return;
      if(handle && JSON.stringify(JSON.parse(await (await handle.getFile()).text()))!==JSON.stringify(file)){
        reset();return status('確認期間檔案已更新，請重新選取並核對。');
      }
      if(ticket!==generation||scope!==owner()||signature()!==fingerprint)return report('帳本已變動，請重新核對。');
      const message=await save(applyPsc(file,book(),items,quote));
      if(ticket===generation){preview(file);report(message)}
    }catch(e){report(e.message||'請重新選取預覽檔。')}finally{saving=false;update()}
  };
  setInterval(()=>{
    if(!file||saving||reading)return;
    if(scope!==owner())return reset();
    if(handle&&!document.hidden)void read(handle,generation);
    else if(!get('Actions').hidden && pscReview(file,book()).lock)preview(file);
  },30000);
  return {reset};
}
