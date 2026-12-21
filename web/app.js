const $=s=>document.querySelector(s);
const API='https://brookvale-bins-push.patonar.workers.dev';
fetch(API+'/visit',{method:'POST',keepalive:true}).catch(()=>{});
const FEED='https://patonar.github.io/brookvale-bins/brookvale-bins.ics';
const fmt=new Intl.DateTimeFormat('en-GB',{dateStyle:'full',timeZone:'UTC'});
const ukToday=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const day=s=>new Date(s+'T00:00:00Z');
const original=r=>r.event_id.match(/brookvale-(\d{4})(\d{2})(\d{2})@/)?.slice(1).join('-');
const diff=(a,b)=>Math.round((day(a)-day(b))/86400000);
let rows=[];
function render(){
 const today=ukToday(), future=rows.filter(r=>r.date>=today);
 const next=future[0]; if(!next){$('#next-type').textContent='No upcoming dates';return;}
 const green=next.collection==='Recycling'; $('#next').className='hero '+(green?'recycle':'black');
 $('#next-type').textContent=green?'Green bins · Recycling':'Black bins';
 const parts=new Intl.DateTimeFormat('en-GB',{weekday:'long',day:'numeric',month:'long',timeZone:'UTC'}).format(day(next.date));
 $('#next-date').textContent=parts;
 const n=diff(next.date,today);$('#countdown').textContent=n===0?'Today':n===1?'Tomorrow':`In ${n} days`;
 const prev=new Date(day(next.date).getTime()-86400000);
 $('#next-note').textContent=n===0?'Collection day today':n===1?'Put your bin out tonight': 'Put your bin out '+new Intl.DateTimeFormat('en-GB',{weekday:'long',timeZone:'UTC'}).format(prev)+' evening';
 const exceptions=future.filter(r=>original(r)&&original(r)!==r.date).slice(0,3);
 $('#exception').hidden=!exceptions.length;const changed=$('#exception-list');changed.replaceChildren();
 const short=new Intl.DateTimeFormat('en-GB',{weekday:'short',day:'numeric',month:'short',timeZone:'UTC'});
 for(const r of exceptions){const li=document.createElement('li');li.textContent=short.format(day(original(r)))+' → '+short.format(day(r.date));changed.append(li);}
 const list=$('#upcoming');list.replaceChildren();
 for(const r of future.slice(1,6)){const li=document.createElement('li'),bin=document.createElement('span'),text=document.createElement('div'),name=document.createElement('strong'),date=document.createElement('span');
 bin.className='small-bin '+(r.collection==='Black bins'?'black':'');bin.textContent='♻';bin.setAttribute('aria-hidden','true');name.textContent=r.collection;date.textContent=fmt.format(day(r.date));text.append(name,date);if(original(r)!==r.date){const c=document.createElement('span');c.className='changed';c.textContent='Revised date';text.append(c)}li.append(bin,text);list.append(li);}
}
async function refresh(){try{const r=await fetch('collections.json',{cache:'no-cache'});if(!r.ok)throw Error();rows=await r.json();render();$('#stale').hidden=navigator.onLine&&!r.headers.get('X-Brookvale-Offline');}catch{$('#next-type').textContent='Dates unavailable';$('#next-note').textContent='Please check your subscribed calendar.';}}
refresh();setInterval(()=>{if(rows.length)render()},60000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()});window.addEventListener('online',refresh);window.addEventListener('offline',()=>$('#stale').hidden=false);
$('#copy').onclick=async()=>{try{await navigator.clipboard.writeText(FEED);$('#copy-status').textContent='Calendar address copied.'}catch{$('#feed').closest('details').open=true;$('#feed').select();$('#copy-status').textContent='Select and copy the address.'}};
let installPrompt;window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();installPrompt=e;$('#install').hidden=false});$('#install').onclick=async()=>{if(installPrompt){await installPrompt.prompt();installPrompt=null;$('#install').hidden=true}};
const status=s=>$('#push-status').textContent=s;
let reg,publicKey,sub,token,active=false,checking=true,setupUnavailable=false,configured=false,initialising=false,retryable=false;
const ios=/iPhone|iPad|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
const android=/Android/i.test(navigator.userAgent);
const standalone=matchMedia('(display-mode: standalone)').matches||navigator.standalone;
const dialog=$('#reminder-dialog');
$('#manage-reminders').onclick=()=>dialog.showModal();
$('#close-reminders').onclick=()=>dialog.close();
dialog.addEventListener('close',()=>$('#manage-reminders').focus());
const keyBytes=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-s.length%4)%4)),c=>c.charCodeAt(0));
const secret=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,'0')).join('');
async function api(path,body){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);
 try{const r=await fetch(API+path,{signal:controller.signal,cache:'no-store',...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});const j=await r.json();if(!r.ok)throw Error(j.error||'Reminder service unavailable');return j}
 catch(e){if(e.name==='AbortError')throw Error('Reminder service timed out. Try again.');throw e}finally{clearTimeout(timer)}
}
function bounded(promise,ms){let timer;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Device notification check timed out. Try again.')),ms)})]).finally(()=>clearTimeout(timer))}

function controls(){
 $('#enable').hidden=active||configured||setupUnavailable;$('#enable').disabled=checking||!reg||!publicKey;
 $('#test').hidden=!(active||configured);$('#disable').hidden=!sub;$('#diagnostics').hidden=!(active||configured);$('#retry-reminders').hidden=!retryable||checking;
 $('#install-help').hidden=!(ios&&!standalone&&!active);
 $('#android-help').hidden=!(android&&!active&&!configured&&!setupUnavailable);
 $('#reminder-label').textContent=active?'Reminders enabled':configured?'Reminders set up':'Bin reminders';
 $('#reminder-summary-status').textContent=active?'7 pm the evening before':configured?(checking?'Checking reminder service…':'Could not verify service'):checking?'Checking notification support…':setupUnavailable?'See setup options':'Get a reminder the evening before';
 $('#manage-reminders').textContent=active||configured||sub?'Manage':'Set up';
 $('.reminder-summary').classList.toggle('reminders-active',active);
 $('#reminder-icon').textContent=active?'✓':'🔔';
}
const payload=()=>({subscription:sub.toJSON(),token});
async function init(){
 if(initialising)return;
 initialising=true;checking=true;setupUnavailable=false;retryable=false;controls();
 try{
  if(ios&&!standalone){setupUnavailable=true;status('Install the web app to enable reminders on iPhone.');return;}
  if(!('serviceWorker'in navigator)||!('PushManager'in window)||!('Notification'in window)){setupUnavailable=true;status('This browser does not support push reminders. Use the calendar instead.');return;}
  reg=await bounded((async()=>{await navigator.serviceWorker.register('sw.js',{updateViaCache:'none'});return navigator.serviceWorker.ready})(),8000);
  sub=await bounded(reg.pushManager.getSubscription(),8000);token=localStorage.getItem('brookvale-token');
  configured=!!(sub&&token&&Notification.permission==='granted');active=false;controls();
  if(configured){status('Checking your existing reminder subscription…');await api('/subscribe',payload());active=true;status('Reminders enabled on this device.');}
  else{publicKey=(await api('/public-key')).publicKey;status(Notification.permission==='denied'?'Notifications blocked. Allow them in your device settings.':'Reminders are optional.');}
 }catch(e){status('Could not verify reminders: '+e.message);setupUnavailable=true;retryable=true;}
 finally{checking=false;initialising=false;controls();}
}
$('#retry-reminders').onclick=init;
$('#enable').onclick=async()=>{
 $('#enable').disabled=true;
 try{const permission=await Notification.requestPermission();if(permission!=='granted')throw Error('Permission not granted.');
 if(sub&&!token){await sub.unsubscribe();sub=null;}if(!token){token=secret();localStorage.setItem('brookvale-token',token)}
 if(!sub)sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:keyBytes(publicKey)});
 await api('/subscribe',payload());active=true;configured=true;status('Reminders enabled. Send a test to check your device.');
 }catch(e){status(e.message);}controls();
};
let testReceipt=false;
navigator.serviceWorker?.addEventListener('message',e=>{if(e.data?.type==='brookvale-test-received'){testReceipt=true;status(e.data.displayed?'Test arrived on your device. Check Notification Centre.':'Test arrived, but your device could not display it. Check notification settings.')}});
$('#test').onclick=async()=>{const b=$('#test');b.disabled=true;testReceipt=false;status('Sending test notification…');try{await api('/test',payload());if(!testReceipt)status('Test accepted by push service. Check your notifications.')}catch(e){status(e.message)}finally{b.disabled=false}};
$('#local-test').onclick=async()=>{const node=$('#local-status');try{await reg.showNotification('Brookvale Bins device test',{body:'Your device can display notifications.',icon:new URL('icon-192.png',location.href).href,tag:'local-'+Date.now()});node.textContent='Device notification requested. Check Notification Centre.'}catch(e){node.textContent='Device notification failed. Check your notification permissions.'}};
$('#disable').onclick=async()=>{try{if(token)await api('/unsubscribe',payload());await sub.unsubscribe();sub=null;active=false;configured=false;token=null;localStorage.removeItem('brookvale-token');status('Reminders turned off.');setupUnavailable=false;retryable=false;if(!publicKey){try{publicKey=(await api('/public-key')).publicKey}catch(e){setupUnavailable=true;retryable=true;status('Reminders turned off. To enable again, retry the reminder service check.')}}}catch(e){status('Could not turn off reminders: '+e.message)}controls()};
init();
