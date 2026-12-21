import rows from './collections.json' with {type:'json'};
import {CAPACITY} from './schedule.mjs';
import {adminHTML,adminCSS,adminJS} from './admin-ui.mjs';

const security={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",'X-Robots-Tag':'noindex, nofollow'};
const response=(value,status=200,type='application/json')=>new Response(type==='application/json'?JSON.stringify(value):value,{status,headers:{...security,'Content-Type':type+'; charset=utf-8'}});
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const GITHUB='https://api.github.com/repos/patonar/brookvale-bins/contents/collections.csv';
const ACCOUNT='1a64a0c1e867e050c357748447e94852';
const encoder=new TextEncoder();
export const todayUK=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const day=s=>Date.parse(s+'T00:00:00Z');
function validDate(s){return typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(day(s))&&new Date(day(s)).toISOString().slice(0,10)===s;}
export function parseCSV(csv){
 const lines=csv.trimEnd().split(/\r?\n/);if(lines.shift()!=='event_id,date,collection')throw fail('Unexpected schedule format',502);
 const values=lines.map(line=>{const [event_id,date,collection,...rest]=line.split(',');if(rest.length||!/^brookvale-\d{8}@patonar\.github\.io$/.test(event_id)||!validDate(date)||!['Black bins','Recycling'].includes(collection))throw fail('Unexpected schedule format',502);return {event_id,date,collection};});
 if(values.length<1||values.length>300||new Set(values.map(r=>r.event_id)).size!==values.length||new Set(values.map(r=>r.date)).size!==values.length)throw fail('Invalid schedule',502);
 return values;
}
export function editDate(values,id,date,today=todayUK()){
 const existing=values.find(r=>r.event_id===id);
 if(!existing||!validDate(date))throw fail('Choose a valid collection and date.');
 if(existing.date<=today||date<=today)throw fail('Only future collections may be changed.');
 const original=id.slice(10,18).replace(/^(\d{4})(\d{2})(\d{2})$/,'$1-$2-$3');
 if(Math.abs(day(date)-day(original))>14*86400000)throw fail('Choose a date within 14 days of the original Wednesday.');
 if(values.some(r=>r.event_id!==id&&r.date===date))throw fail('Another bin collection is already scheduled for that date.');
 const sorted=[...values].sort((a,b)=>a.event_id.localeCompare(b.event_id)),i=sorted.findIndex(r=>r.event_id===id);
 if((i>0&&date<=sorted[i-1].date)||(i<sorted.length-1&&date>=sorted[i+1].date))throw fail('The new date must stay between the previous and next collections.');
 return values.map(r=>r.event_id===id?{...r,date}:r);
}
const csvText=values=>'event_id,date,collection\r\n'+values.map(r=>[r.event_id,r.date,r.collection].join(',')).join('\r\n')+'\r\n';
async function isAllowed(req,env){
 const password=env.ADMIN_PASSWORD;
 if(typeof password!=='string'||password.length<24)throw fail('Admin access has not been configured.',503);
 const auth=req.headers.get('Authorization')||'';
 if(!auth.startsWith('Bearer ')||auth.length>520)return false;
 const digest=async value=>new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(value)));
 const [a,b]=await Promise.all([digest(auth.slice(7)),digest(password)]);
 let difference=0;for(let i=0;i<a.length;i++)difference|=a[i]^b[i];return difference===0;
}
async function github(env,method='GET',payload){
 if(!env.GITHUB_SCHEDULE_TOKEN)throw fail('Date editing needs the GitHub schedule token.',503);
 let result;
 try{
  // Workers before 2026-12-22 reject redirect:'error' before sending the request.
  // Manual mode never follows a redirect or forwards the Authorization header.
  result=await fetch(GITHUB+(method==='GET'?'?ref=main':''),{method,redirect:'manual',signal:AbortSignal.timeout(12000),headers:{Authorization:'Bearer '+env.GITHUB_SCHEDULE_TOKEN,Accept:'application/vnd.github+json','User-Agent':'Brookvale-Bins-Admin','X-GitHub-Api-Version':'2022-11-28',...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{})});
 }catch(e){throw fail(e?.name==='TimeoutError'||e?.name==='AbortError'?'GitHub schedule request timed out. Try refreshing.':'Could not connect to GitHub. Try refreshing.',502);}
 if([409,422].includes(result.status))throw fail('Schedule changed since you opened it. Refresh and try again.',409);
 if(result.status>=300&&result.status<400)throw fail('GitHub returned an unexpected redirect. No credentials were forwarded.',502);
 if(result.status===401)throw fail('GitHub rejected the schedule token (401). Check that it is valid and has not expired.',502);
 if(result.status===403||result.status===404)throw fail('GitHub denied schedule access (HTTP '+result.status+'). Check the repository and Contents permissions.',502);
 if(!result.ok)throw fail('GitHub returned HTTP '+result.status+'. Try refreshing or check the schedule token.',502);
 try{return await result.json();}catch{throw fail('GitHub returned an unreadable schedule response.',502);}
}
async function repositorySchedule(env){
 const file=await github(env);
 if(file.encoding!=='base64'||typeof file.content!=='string'||!/^[a-f0-9]{40}$/.test(file.sha))throw fail('Schedule could not be read.',502);
 return {sha:file.sha,rows:parseCSV(atob(file.content.replace(/\s/g,'')))};
}
export function metric(env,type){
 try{env.ANALYTICS?.writeDataPoint({indexes:[type],blobs:[type],doubles:[1]});}catch{/* Analytics must never interrupt reminders. */}
}
async function publicSchedule(){
 try{const r=await fetch('https://patonar.github.io/brookvale-bins/collections.json',{redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(8000)});if(!r.ok)return null;const value=await r.json();return Array.isArray(value)?value:null;}catch{return null;}
}
async function analytics(env){
 if(!env.ANALYTICS_READ_TOKEN)return null;
 try{
 const sql="SELECT blob1 AS metric, SUM(_sample_interval * double1) AS total FROM brookvale_metrics WHERE timestamp >= NOW() - INTERVAL '7' DAY GROUP BY metric";
 const r=await fetch('https://api.cloudflare.com/client/v4/accounts/'+ACCOUNT+'/analytics_engine/sql',{method:'POST',redirect:'manual',signal:AbortSignal.timeout(8000),headers:{Authorization:'Bearer '+env.ANALYTICS_READ_TOKEN},body:sql});
 if(!r.ok)return null;
 const value=await r.json();if(!Array.isArray(value.data))return null;
 const counts={opens:0,subscribe:0,accepted:0,failed:0,expired:0};
 for(const row of value.data)if(Object.hasOwn(counts,row.metric)&&Number.isFinite(Number(row.total)))counts[row.metric]=Math.round(Number(row.total));
 return counts;
 }catch{return null;}
}
export async function admin(req,env){
 const url=new URL(req.url),path=url.pathname;
 if(req.method==='GET'){
  if(path==='/admin'||path==='/admin/')return response(adminHTML,200,'text/html');
  if(path==='/admin/app.js')return response(adminJS,200,'text/javascript');
  if(path==='/admin/style.css')return response(adminCSS,200,'text/css');
 }
 if(!['/admin/api/status','/admin/api/date'].includes(path))return response({error:'Not found'},404);
 try{
  if(!(await env.API_LIMIT.limit({key:'admin:'+(req.headers.get('CF-Connecting-IP')||'unknown')})).success)throw fail('Too many attempts. Wait a minute.',429);
  if(!await isAllowed(req,env))throw fail('Incorrect admin password.',401);
  if(req.headers.get('Sec-Fetch-Site')==='cross-site')throw fail('Origin not allowed.',403);
  if(path==='/admin/api/status'&&req.method==='GET'){
   const list=await env.SUBSCRIPTIONS.list({prefix:'sub:',limit:CAPACITY+1});
   // Never return subscription IDs, endpoints, or credentials.
   let source=null,sourceError=null;
   const [counts,published]=await Promise.all([analytics(env),publicSchedule(),(async()=>{try{source=await repositorySchedule(env)}catch(e){sourceError=e.status?e.message:'Schedule not available.'}})()]);
   return response({registered:list.keys.length,countComplete:list.list_complete,capacity:CAPACITY,counts,analyticsConfigured:!!env.ANALYTICS_READ_TOKEN,source,sourceError,workerRows:rows,pagesMatch:source&&published?source.rows.length===published.length&&source.rows.every(r=>published.some(p=>p.event_id===r.event_id&&p.date===r.date&&p.collection===r.collection)):null,today:todayUK()});
  }
  if(path==='/admin/api/date'&&req.method==='POST'){
   if(req.headers.get('Origin')!==url.origin||req.headers.get('Content-Type')?.split(';')[0]!=='application/json')throw fail('Origin not allowed.',403);
   const length=Number(req.headers.get('Content-Length')||0);if(length>1024)throw fail('Request too large.',413);
   const reader=req.body?.getReader();if(!reader)throw fail('Missing request.');
   let total=0,parts='';const decoder=new TextDecoder();while(true){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>1024){await reader.cancel();throw fail('Request too large.',413)}parts+=decoder.decode(value,{stream:true});}
   let body;try{body=JSON.parse(parts+decoder.decode())}catch{throw fail('Invalid request.')}
   const saved=await repositorySchedule(env);
   if(body.sha!==saved.sha)throw fail('Schedule changed. Refresh and try again.',409);
   const modified=editDate(saved.rows,body.eventId,body.date);
   const before=saved.rows.find(r=>r.event_id===body.eventId);
   if(before.date===body.date)return response({ok:true,unchanged:true});
   const result=await github(env,'PUT',{sha:saved.sha,branch:'main',content:btoa(csvText(modified)),message:'Update collection date: '+before.date+' to '+body.date});
   return response({ok:true,commit:result.commit?.sha||null});
  }
  return response({error:'Method not allowed'},405);
 }catch(e){return response({error:e.status?e.message:'Admin service unavailable. Try again.'},e.status||500);}
}
