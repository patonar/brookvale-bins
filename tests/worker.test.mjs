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
