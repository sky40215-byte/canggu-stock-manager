export function mountNotifications({client,state,save}) {
  const el=id=>document.getElementById(id);
  el('pushSettings').innerHTML=`<h3>通知中心</h3>
    <div id="noticesList"></div>
    <p class="personal-muted">依台股收盤價、公告配息日、集中度及日誌回顧日檢查。每天台北時間 16:30、22:30 排程執行。推播只顯示有新提醒，詳細內容請登入查看。</p>
    <form id="pushForm">
    <div class="personal-toolbar">
      <label><input type="checkbox" value="price" checked> 台股到價</label>
      <label><input type="checkbox" value="dividend" checked> 股息待核對</label>
      <label><input type="checkbox" value="risk" checked> 集中度</label>
      <label><input type="checkbox" value="review" checked> 日誌回顧</label>
    </div>
    <div class="personal-toolbar"><label>單一持股占比門檻（%）<input type="number" id="riskGate" min="1" max="100" value="40" required></label>
      <button type="submit" class="primary-button" id="pushEnable">開啟本機推播</button>
      <button type="button" id="pushTest" class="secondary-button" hidden>發送測試</button>
      <button type="button" id="pushOff" class="secondary-button" hidden>停用本機推播</button></div>
    </form><p class="personal-muted" id="pushStatus" role="status"></p>`;
  const note=t=>{el('pushStatus').textContent=t};
  const categories=[...el('pushForm').querySelectorAll('[type=checkbox]')];
  const invoke=async(action,endpoint,extra={})=>{
    if(!client()) throw Error('請登入雲端帳號。');
    const {data,error}=await client().functions.invoke('duangu-daily',{body:{action,endpoint,...extra}});
    if(error) throw Error('推播設定未完成，請確認已登入、瀏覽器支援及網站通知權限。');
    return data;
  };
  const toggle=enabled=>{
    el('pushTest').hidden=el('pushOff').hidden=!enabled;
    el('pushEnable').textContent=enabled?'儲存推播設定':'開啟本機推播';
  };
  const manager=async()=>{
    if(!('serviceWorker' in navigator) || !window.PushManager || !window.Notification)throw Error('此瀏覽器沒有提供網頁推播。可改用支援推播的瀏覽器或主畫面 App。');
    const r=await navigator.serviceWorker.getRegistration();
    if(!r?.active)throw Error('網站服務尚未就緒，請重新整理後再試。');
    return r.pushManager;
  };
  let ready=false;
  async function open(){
    if(ready||!client())return;
    ready=true;
    el('riskGate').value=state().settings.riskPercent||40;
    try{
      const s=await (await manager()).getSubscription();
      const current=s?(await invoke('status',s.endpoint)).categories:[];
      if(current.length)categories.forEach(c=>{c.checked=current.includes(c.value)});
      toggle(!!current.length);
      note(!state().dailyEnabled?'每日記錄已暫停。開啟推播會一併啟用每日記錄。':current.length?'本機已開啟推播。':'尚未開啟本機推播。');
    }catch(e){note(e.message);ready=false}
  }
  el('pushForm').onsubmit=async e=>{
    e.preventDefault();const selected=categories.filter(c=>c.checked).map(c=>c.value);
    if(!selected.length)return note('請選擇至少一種通知。');
    if(!client())return note('推播需登入雲端帳號。');
    try{
      if(!window.Notification || await Notification.requestPermission()!=='granted') return note('請在瀏覽器的網站設定允許通知。');
      const mgr=await manager(),{key}=await invoke('key');
      const sub=await mgr.getSubscription() || await mgr.subscribe({userVisibleOnly:true,applicationServerKey:key});
      await invoke('subscribe',sub.endpoint,{categories:selected});
      state().settings.riskPercent=el('riskGate').valueAsNumber;state().dailyEnabled=true;save();
      toggle(true);note('設定已儲存，可發送測試通知。');
    }catch(e){note(e.message)}
  };
  el('pushTest').onclick=async()=>{
    try{const sub=await (await manager()).getSubscription();note((await invoke('test',sub?.endpoint)).ok?'推播服務已接受，請檢查本機通知。':'未能送達，請重設推播。')}catch(e){note(e.message)}
  };
  async function disable(){
    const s=await (await manager()).getSubscription();
    if(s){await invoke('disable',s.endpoint);await s.unsubscribe()}
    toggle(false);note('已停用此裝置的推播。');
  }
  el('pushOff').onclick=()=>disable().catch(e=>note(e.message));
  return {open,disable};
}
