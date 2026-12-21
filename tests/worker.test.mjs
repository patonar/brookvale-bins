import test from 'node:test';
import assert from 'node:assert/strict';
import {createECDH, hkdfSync, createDecipheriv, randomBytes, createPublicKey, verify} from 'node:crypto';
import rows from '../worker/collections.json' with {type:'json'};
import {due,reminder} from '../worker/schedule.mjs';
import {encrypt,vapid,publicKey} from '../worker/push.mjs';
import {validate,handle,runSchedule,consume} from '../worker/index.mjs';
const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
const jwk=await crypto.subtle.exportKey('jwk',pair.privateKey);
const ecdh=createECDH('prime256v1');ecdh.generateKeys();
const auth=randomBytes(16),sub={endpoint:'https://fcm.googleapis.com/fcm/send/example',keys:{p256dh:ecdh.getPublicKey().toString('base64url'),auth:auth.toString('base64url')}};
const token='a'.repeat(64),origin='https://patonar.github.io';
function fixture(){
 const storage=new Map(),queued=[];
 const kv={get:async(k,type)=>storage.has(k)?type==='json'?JSON.parse(storage.get(k)):storage.get(k):null,put:async(k,v)=>storage.set(k,v),delete:async k=>storage.delete(k),list:async({prefix,limit})=>{const keys=[...storage.keys()].filter(k=>k.startsWith(prefix));return {keys:keys.slice(0,limit).map(name=>({name})),list_complete:keys.length<=limit}}};
 const limit={limit:async()=>({success:true})};
 return {storage,queued,env:{SUBSCRIPTIONS:kv,VAPID_PRIVATE_JWK:JSON.stringify(jwk),API_LIMIT:limit,TEST_LIMIT:limit,REMINDERS:{sendBatch:async items=>queued.push(...items)}}};
}
const post=(path,body={subscription:sub,token},o=origin)=>new Request('https://example.workers.dev'+path,{method:'POST',headers:{Origin:o,'Content-Type':'application/json'},body:JSON.stringify(body)});
test('winter, summer and revised dates: 19:00 UK local only',()=>{
 assert.equal(due(new Date('2026-12-30T19:00Z'),rows).event.date,'2026-12-31');
 assert.equal(due(new Date('2027-01-06T19:00Z'),rows).event.date,'2027-01-07');
 assert.equal(due(new Date('2026-12-29T19:00Z'),rows),null);
 assert.equal(due(new Date('2027-06-08T18:00Z'),rows).event.date,'2027-06-09');
 assert.equal(due(new Date('2027-06-08T19:00Z'),rows),null);
 assert.equal(reminder(due(new Date('2026-12-30T19:00Z'),rows).event).body,"Don't forget to put your black bin out tonight. Collection is Thursday 31 December this week.");
 assert.equal(reminder(due(new Date('2027-01-06T19:00Z'),rows).event).body,"Don't forget to put your green recycling bin out tonight. Collection is Thursday 7 January this week.");
 assert.equal(reminder(due(new Date('2026-12-22T19:00Z'),rows).event).body,'Put your green recycling bin out tonight.');
});
test('Web Push ciphertext decrypts with independent Node crypto implementation',async()=>{
 const payload={title:'Black bins tomorrow!',body:'Put your black bin out tonight.'};
 const input=Buffer.from(await encrypt(sub,payload)),salt=input.subarray(0,16),sender=input.subarray(21,86);
 assert.equal(input.readUInt32BE(16),4096);assert.equal(input[20],65);
 const secret=ecdh.computeSecret(sender);
 const keymat=hkdfSync('sha256',secret,auth,Buffer.concat([Buffer.from('WebPush: info\0'),ecdh.getPublicKey(),sender]),32);
 const cek=hkdfSync('sha256',keymat,salt,Buffer.from('Content-Encoding: aes128gcm\0'),16);
 const nonce=hkdfSync('sha256',keymat,salt,Buffer.from('Content-Encoding: nonce\0'),12);
 const decipher=createDecipheriv('aes-128-gcm',Buffer.from(cek),Buffer.from(nonce));decipher.setAuthTag(input.subarray(-16));
 const plain=Buffer.concat([decipher.update(input.subarray(86,-16)),decipher.final()]);
 assert.equal(plain.at(-1),2);assert.deepEqual(JSON.parse(plain.subarray(0,-1)),payload);
});
test('VAPID ES256 JWT verifies independently and audience is scoped',async()=>{
 const header=await vapid(jwk,new URL(sub.endpoint).origin),jwt=header.match(/t=([^,]+)/)[1],parts=jwt.split('.');
 assert.equal(JSON.parse(Buffer.from(parts[1],'base64url')).aud,'https://fcm.googleapis.com');
 assert.ok(verify('sha256',Buffer.from(parts.slice(0,2).join('.')),{key:createPublicKey({key:jwk,format:'jwk'}),dsaEncoding:'ieee-p1363'},Buffer.from(parts[2],'base64url')));
 assert.ok(header.endsWith(publicKey(jwk)));
});
test('endpoint allowlist rejects local, lookalike and non-HTTPS endpoints',()=>{
 for(const endpoint of ['http://fcm.googleapis.com/a','https://localhost/a','https://fcm.googleapis.com.evil.test/a','https://user@fcm.googleapis.com/a','https://fcm.googleapis.com:8443/a'])assert.throws(()=>validate({...sub,endpoint}));
 assert.deepEqual(validate(sub),sub);
 assert.equal(validate({...sub,endpoint:'https://web.push.apple.com/a'}).endpoint,'https://web.push.apple.com/a');
});
test('origins, device credential, idempotent renew, unsubscribe',async()=>{
 const {storage,env}=fixture();
 assert.equal((await handle(post('/subscribe',undefined,'https://evil.test'),env)).status,403);
 assert.equal((await handle(post('/subscribe'),env)).status,200);
 const stored=[...storage.values()][0];
 assert.equal((await handle(post('/subscribe'),env)).status,200);assert.equal([...storage.values()][0],stored);
 assert.equal((await handle(post('/unsubscribe',{subscription:sub,token:'b'.repeat(64)}),env)).status,403);
 assert.equal((await handle(post('/unsubscribe'),env)).status,200);assert.equal(storage.size,0);
});
test('rate limit refuses mutation',async()=>{const {env}=fixture();env.API_LIMIT={limit:async()=>({success:false})};assert.equal((await handle(post('/subscribe'),env)).status,429)});
test('scheduler queues only actual next-day reminders; queue delivery dedup and expiry',async()=>{
 const {storage,queued,env}=fixture();await handle(post('/subscribe'),env);
 await runSchedule(new Date('2026-12-29T19:00Z'),env);assert.equal(queued.length,0);
 await runSchedule(new Date('2026-12-30T19:00Z'),env);assert.equal(queued.length,1);
 let acks=0,sent=0,retries=0;const message={body:queued[0].body,ack:()=>acks++,retry:()=>retries++};
 const now=new Date('2026-12-30T19:00Z'),deliver=async()=>{sent++;return 201};
 await consume(message,env,deliver,now);await consume(message,env,deliver,now);
 assert.equal(sent,1);assert.equal(acks,2);assert.equal(retries,0);
 await consume(message,env,deliver,new Date('2026-12-31T00:00Z'));assert.equal(sent,1);
 // Fresh event, expired endpoint removed.
 queued.length=0;await runSchedule(new Date('2027-01-06T19:00Z'),env);
 await consume({...message,body:queued[0].body},env,async()=>410,new Date('2027-01-06T19:00Z'));
 assert.equal([...storage.keys()].filter(k=>k.startsWith('sub:')).length,0);
});
test('subscription cap stops new devices',async()=>{
 const {storage,env}=fixture();
 for(let i=0;i<250;i++)storage.set('sub:'+i.toString(16).padStart(64,'0'),'{}');
 assert.equal((await handle(post('/subscribe'),env)).status,503);
});
test('queue transient errors retry, permanent errors do not',async()=>{
 const {env,queued}=fixture();await handle(post('/subscribe'),env);
 await runSchedule(new Date('2026-12-30T19:00Z'),env);
 let retries=0,acks=0;
 const message={body:queued[0].body,ack:()=>acks++,retry:()=>retries++};
 await consume(message,env,async()=>503,new Date('2026-12-30T19:00Z'));assert.equal(retries,1);assert.equal(acks,0);
 await consume(message,env,async()=>403,new Date('2026-12-30T19:00Z'));assert.equal(acks,1);
});
test('test request is high urgency and provider errors are reported safely',async()=>{
 const {env}=fixture();await handle(post('/subscribe'),env);
 const saved=globalThis.fetch;
 try{
  globalThis.fetch=async(request)=>{
   assert.equal(request.url,sub.endpoint);assert.equal(request.headers.get('Urgency'),'high');assert.equal(request.headers.get('TTL'),'300');assert.equal(request.redirect,'manual');
   return new Response(JSON.stringify({reason:'BadJwtToken',private:'DO_NOT_EXPOSE'}),{status:403});
  };
  let r=await handle(post('/test'),env);assert.equal(r.status,502);const error=(await r.json()).error;
  assert.match(error,/HTTP 403: BadJwtToken/);assert.doesNotMatch(error,/DO_NOT_EXPOSE/);
  globalThis.fetch=async()=>{throw new TypeError('private endpoint details')};
  r=await handle(post('/test'),env);assert.equal(r.status,502);const message=(await r.json()).error;
  assert.match(message,/connection to push provider \(TypeError\)/);assert.doesNotMatch(message,/private endpoint/);
  globalThis.fetch=async()=>new Response(null,{status:201});r=await handle(post('/test'),env);assert.equal(r.status,200);
 }finally{globalThis.fetch=saved;}
});

test('admin authentication, no secret or device identifiers in responses, origin check, concurrency and date validation',async()=>{
 const {env,storage}=fixture();const password='test-only-password-abcdef12345';
 const {editDate,parseCSV}=await import('../worker/admin.mjs');
 const future=rows.find(r=>r.date==='2028-10-04'),source=rows.map(r=>[r.event_id,r.date,r.collection].join(',')).join('\r\n');
 const csv='event_id,date,collection\r\n'+source+'\r\n';
 const original=parseCSV(csv);
 assert.throws(()=>editDate(original,future.event_id,'2028-10-04','2028-10-04'),/future/);
 assert.throws(()=>editDate(original,future.event_id,'2028-02-30','2028-01-01'),/valid/);
 assert.throws(()=>editDate(original,future.event_id,'2028-10-11','2028-01-01'),/already/);
 assert.throws(()=>editDate(original,future.event_id,'2028-10-20','2028-01-01'),/14 days/);
 assert.deepEqual(editDate(original,future.event_id,'2028-10-05','2028-01-01').find(r=>r.event_id===future.event_id),{...future,date:'2028-10-05'});
 const request=(path,opts={})=>new Request('https://example.workers.dev/admin'+path,opts);
 assert.equal((await handle(request('/'),env)).status,200);
 assert.equal((await handle(request('/api/status'),env)).status,503);
 env.ADMIN_PASSWORD=password;env.GITHUB_SCHEDULE_TOKEN='github-secret-test';env.ANALYTICS_READ_TOKEN='analytic-secret-test';
 const auth={Authorization:'Bearer '+password};
 assert.equal((await handle(request('/api/status'),env)).status,401);
 assert.equal((await handle(request('/api/status',{headers:{...auth,'Sec-Fetch-Site':'cross-site'}}),env)).status,403);
 storage.set('sub:'+'a'.repeat(64),'{"private":"SECRET_DEVICE"}');storage.set('sent:example','1');
 let puts=0,commit;
 const saved=globalThis.fetch;
 try{
 globalThis.fetch=async(url,opts)=>{
  assert.equal(opts.redirect,'manual','Worker compatibility date requires manual redirect handling');
  if(url.includes('analytics_engine'))return Response.json({data:[{metric:'opens',total:12}]});
  if(url.includes('patonar.github.io/brookvale-bins/collections.json'))return Response.json(rows);
  assert.ok(url.startsWith('https://api.github.com/repos/patonar/brookvale-bins/contents/collections.csv'));
  if(opts.method==='PUT'){puts++;commit=JSON.parse(opts.body);return Response.json({commit:{sha:'b'.repeat(40)}});}
  return Response.json({encoding:'base64',content:btoa(csv),sha:'a'.repeat(40)});
 };
 const r=await handle(request('/api/status',{headers:auth}),env);assert.equal(r.status,200);assert.equal(r.headers.get('Cache-Control'),'no-store');
 const data=await r.json();assert.equal(data.registered,1);assert.equal(data.counts.opens,12);assert.equal(data.source.rows.length,rows.length);assert.equal(data.pagesMatch,true);
 assert.doesNotMatch(JSON.stringify(data),/SECRET_DEVICE|sub:|github-secret-test|analytic-secret-test/);
 const change=(body,origin='https://example.workers.dev')=>request('/api/date',{method:'POST',headers:{...auth,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
 const good={eventId:future.event_id,date:'2028-10-05',sha:'a'.repeat(40)};
 assert.equal((await handle(change(good,'https://evil.test'),env)).status,403);
 assert.equal((await handle(change({...good,sha:'c'.repeat(40)}),env)).status,409);
 assert.equal((await handle(change({...good,date:'2028-10-11'}),env)).status,400);
 assert.equal(puts,0);
 assert.equal((await handle(change(good),env)).status,200);
 assert.equal(puts,1);assert.equal(commit.sha,good.sha);assert.equal(commit.branch,'main');
 const changed=parseCSV(atob(commit.content));assert.equal(changed.length,rows.length);
 assert.deepEqual(changed.map(r=>r.event_id),original.map(r=>r.event_id));assert.equal(changed.find(r=>r.event_id===future.event_id).date,'2028-10-05');
 }finally{globalThis.fetch=saved;}
});

test('aggregate metric tracking never exposes device identifiers or changes subscriptions',async()=>{
 const {env,storage}=fixture();const events=[];env.ANALYTICS={writeDataPoint:p=>events.push(p)};
 await handle(post('/visit',{}),env);await handle(post('/subscribe'),env);await handle(post('/subscribe'),env);
 assert.deepEqual(events.map(e=>e.blobs),[['opens'],['subscribe']]);assert.equal(storage.size,1);
 assert.doesNotMatch(JSON.stringify(events),/endpoint|token|p256dh/);
 env.ANALYTICS={writeDataPoint(){throw Error('analytics down')}};
 assert.equal((await handle(post('/visit',{}),env)).status,200);
});

test('admin GitHub errors are actionable and redirects are never followed',async()=>{
 const {env}=fixture();env.ADMIN_PASSWORD='test-only-password-abcdef12345';env.GITHUB_SCHEDULE_TOKEN='fake-secret-token';
 const req=()=>new Request('https://example.workers.dev/admin/api/status',{headers:{Authorization:'Bearer '+env.ADMIN_PASSWORD}});
 const saved=globalThis.fetch;let status=302,requests=0;
 try{
 globalThis.fetch=async(url,opts)=>{
  assert.equal(opts.redirect,'manual');
  if(url.includes('patonar.github.io/'))return Response.json(rows);
  requests++;return new Response(null,{status,headers:{Location:'https://untrusted.example/'}});
 };
 let data=await (await handle(req(),env)).json();assert.match(data.sourceError,/unexpected redirect/);assert.equal(requests,1);
 status=401;data=await (await handle(req(),env)).json();assert.match(data.sourceError,/token \(401\)/);
 status=403;data=await (await handle(req(),env)).json();assert.match(data.sourceError,/Contents permissions/);
 globalThis.fetch=async()=>{throw new TypeError('secret fake-secret-token')};
 data=await (await handle(req(),env)).json();assert.match(data.sourceError,/connect to GitHub/);assert.doesNotMatch(JSON.stringify(data),/fake-secret-token/);
 }finally{globalThis.fetch=saved;}
});
