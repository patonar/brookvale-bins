import rows from './collections.json' with {type:'json'};
import {bytes,publicKey,send} from './push.mjs';
import {due,reminder,CAPACITY} from './schedule.mjs';
import {admin,metric} from './admin.mjs';
const ORIGIN='https://patonar.github.io';
const enc=new TextEncoder();
const headers={'Access-Control-Allow-Origin':ORIGIN,'Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type','Cache-Control':'no-store','Content-Type':'application/json','Vary':'Origin','X-Content-Type-Options':'nosniff'};
const reply=(obj,status=200)=>new Response(JSON.stringify(obj),{status,headers});
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
async function hash(s){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(s))),v=>v.toString(16).padStart(2,'0')).join('')}
export function validate(s){
 if(!s||typeof s.endpoint!=='string'||s.endpoint.length>1200||!s.keys)throw fail('Invalid subscription');
 const u=new URL(s.endpoint);
 const host=u.hostname;
 if(u.protocol!=='https:'||u.username||u.password||u.port||u.hash||!(host==='fcm.googleapis.com'||host==='updates.push.services.mozilla.com'||host.endsWith('.push.apple.com')))throw fail('Unsupported push endpoint');
 if(!u.pathname||u.pathname==='/')throw fail('Invalid push endpoint');
 for(const [k,n] of [['p256dh',65],['auth',16]])if(typeof s.keys[k]!=='string'||!/^[A-Za-z0-9_-]+$/.test(s.keys[k])||bytes(s.keys[k]).length!==n)throw fail('Invalid encryption keys');
 if(bytes(s.keys.p256dh)[0]!==4)throw fail('Invalid public key');
 return {endpoint:s.endpoint,keys:{p256dh:s.keys.p256dh,auth:s.keys.auth}};
}
async function body(req){const reader=req.body?.getReader();if(!reader)throw fail('Missing body');let size=0,result='';const decoder=new TextDecoder();for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>4096){await reader.cancel();throw fail('Body too large',413)}result+=decoder.decode(value,{stream:true})}return JSON.parse(result+decoder.decode())}
async function limit(binding,key){if(!(await binding.limit({key})).success)throw fail('Please wait before trying again.',429)}
export async function handle(req,env){
 if(new URL(req.url).pathname.startsWith('/admin'))return admin(req,env);
 if(req.headers.get('Origin')!==ORIGIN)return reply({error:'Origin not allowed'},403);
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
 const path=new URL(req.url).pathname;
 try{
 if(path==='/visit'&&req.method==='POST'){await limit(env.API_LIMIT,'visit:'+(req.headers.get('CF-Connecting-IP')||'unknown'));metric(env,'opens');return reply({ok:true});}
 const jwk=JSON.parse(env.VAPID_PRIVATE_JWK||'null');if(!jwk?.d)throw fail('Reminders are not configured',503);
 if(path==='/public-key'&&req.method==='GET')return reply({publicKey:publicKey(jwk)});
 if(req.method!=='POST'||!['/subscribe','/unsubscribe','/test'].includes(path))return reply({error:'Not found'},404);
 await limit(env.API_LIMIT,req.headers.get('CF-Connecting-IP')||'unknown');
 const b=await body(req),s=validate(b.subscription);
 if(typeof b.token!=='string'||!/^[0-9a-f]{64}$/.test(b.token))throw fail('Invalid device credential');
 const id=await hash(s.endpoint),tokenHash=await hash(b.token);
 const prefix='sub:',key=prefix+id;
 const old=await env.SUBSCRIPTIONS.get(key,'json');
 if(old&&old.tokenHash!==tokenHash)throw fail('Device credential mismatch',403);
 if(path==='/subscribe'){
  if(!old){const list=await env.SUBSCRIPTIONS.list({prefix,limit:CAPACITY});if(list.keys.length>=CAPACITY)throw fail('Reminders at capacity. Try again later or use the calendar.',503);}
  // Renew at most weekly, so reopening the app does not consume writes.
  if(!old||Date.now()-old.updated>7*86400000||JSON.stringify(old.subscription)!==JSON.stringify(s))
    await env.SUBSCRIPTIONS.put(key,JSON.stringify({subscription:s,tokenHash,updated:Date.now()}),{expirationTtl:365*86400});
  if(!old)metric(env,'subscribe');
  return reply({ok:true});
 }
 if(path==='/unsubscribe'){if(old)await env.SUBSCRIPTIONS.delete(key);return reply({ok:true});}
 if(!old)throw fail('Subscription not yet available. Wait a minute and try again.',404);
 try{await limit(env.TEST_LIMIT,id);await limit(env.TEST_LIMIT,'ip:'+(req.headers.get('CF-Connecting-IP')||'unknown'));}
 catch(e){if(e.status)throw e;throw fail('Test rate limiter temporarily unavailable.',503);}
 let providerReason='';
 const result=await send(old.subscription,{title:'Brookvale Bins test',body:'Your bin reminders are working!',tag:'test-'+Date.now()},jwk,{test:true,onReject:r=>providerReason=r});
 if([404,410].includes(result)){await env.SUBSCRIPTIONS.delete(key);throw fail('Subscription expired. Turn off and enable reminders again.',410)}
 if(result<200||result>=300)throw fail('Push service rejected the notification (HTTP '+result+(providerReason?': '+providerReason:'')+').',502);
 return reply({ok:true});
 }catch(e){if(!e.status)console.warn('Reminder API failed',e.name||'Error');return reply({error:e.status?e.message:'Reminder service unavailable ('+(e instanceof SyntaxError?'invalid request or configuration':'internal error')+').'},e.status||500)}
}
export async function runSchedule(when,env){
 const task=due(when,rows);if(!task)return;
 const {event}=task,kv=env.SUBSCRIPTIONS;
 if(!env.VAPID_PRIVATE_JWK)return;
 const list=await kv.list({prefix:'sub:',limit:CAPACITY});
 if(!list.list_complete)console.warn('Subscription capacity exceeded');
 // Messages contain only opaque KV IDs, never the subscription keys.
 for(let i=0;i<list.keys.length;i+=100){
  await env.REMINDERS.sendBatch(list.keys.slice(i,i+100).map(({name})=>({body:{name,eventId:event.event_id,date:event.date}})));
 }
}
export async function consume(message,env,deliver=send,now=new Date()){
 const {name,eventId,date}=message.body;
 const event=rows.find(r=>r.event_id===eventId&&r.date===date);
 const localDate=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
 const previous=new Date(Date.parse(date+'T00:00:00Z')-86400000).toISOString().slice(0,10);
 // Never send an outdated reminder after midnight or after a schedule correction.
 if(!event||localDate!==previous||!/^sub:[a-f0-9]{64}$/.test(name)){message.ack();return;}
 const kv=env.SUBSCRIPTIONS,marker='sent:'+eventId+':'+date+':'+name;
 try{
  if(await kv.get(marker)){message.ack();return}
  const entry=await kv.get(name,'json');if(!entry){message.ack();return}
  const code=await deliver(validate(entry.subscription),reminder(event),JSON.parse(env.VAPID_PRIVATE_JWK));
  if(code===404||code===410){await kv.delete(name);metric(env,'expired');message.ack();return}
  if(code>=200&&code<300){await kv.put(marker,'1',{expirationTtl:14*86400});metric(env,'accepted');message.ack();return}
  metric(env,'failed');
  if(code===429||code>=500){message.retry({delaySeconds:60});return}
  console.warn('Push service rejected reminder',code);message.ack();
 }catch{metric(env,'failed');message.retry({delaySeconds:60});}
}
export default {fetch:handle,scheduled(controller,env,ctx){ctx.waitUntil(runSchedule(new Date(controller.scheduledTime),env));},
 async queue(batch,env){for(const message of batch.messages)await consume(message,env);}};
