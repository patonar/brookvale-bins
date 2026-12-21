// RFC 8291 / RFC 8188 single-record aes128gcm; RFC 8292 VAPID.
const enc=new TextEncoder();
export const bytes=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-s.length%4)%4)),c=>c.charCodeAt(0));
export const b64=a=>btoa(String.fromCharCode(...new Uint8Array(a))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
export const concat=(...a)=>{const out=new Uint8Array(a.reduce((n,x)=>n+x.byteLength,0));let i=0;for(const x of a){out.set(new Uint8Array(x),i);i+=x.byteLength;}return out;};
async function hkdf(ikm,salt,info,len){const k=await crypto.subtle.importKey('raw',ikm,'HKDF',false,['deriveBits']);return new Uint8Array(await crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt,info},k,len*8));}
export function publicKey(jwk){return b64(concat(Uint8Array.of(4),bytes(jwk.x),bytes(jwk.y)));}
export async function encrypt(sub,payload){
 const ua=bytes(sub.keys.p256dh),auth=bytes(sub.keys.auth),salt=crypto.getRandomValues(new Uint8Array(16));
 const pair=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
 const sender=new Uint8Array(await crypto.subtle.exportKey('raw',pair.publicKey));
 const peer=await crypto.subtle.importKey('raw',ua,{name:'ECDH',namedCurve:'P-256'},false,[]);
 const shared=await crypto.subtle.deriveBits({name:'ECDH',public:peer},pair.privateKey,256);
 const ikm=await hkdf(shared,auth,concat(enc.encode('WebPush: info\0'),ua,sender),32);
 const [cek,nonce]=await Promise.all([hkdf(ikm,salt,enc.encode('Content-Encoding: aes128gcm\0'),16),hkdf(ikm,salt,enc.encode('Content-Encoding: nonce\0'),12)]);
 const key=await crypto.subtle.importKey('raw',cek,'AES-GCM',false,['encrypt']);
 const plain=concat(enc.encode(JSON.stringify(payload)),Uint8Array.of(2));
 if(plain.length>3993)throw Error('Push payload too large');
 const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce},key,plain);
 return concat(salt,Uint8Array.of(0,0,16,0,sender.length),sender,cipher);
}
export async function vapid(jwk,aud){
 const key=await crypto.subtle.importKey('jwk',jwk,{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
 const input=b64(enc.encode(JSON.stringify({typ:'JWT',alg:'ES256'})))+'.'+b64(enc.encode(JSON.stringify({aud,exp:Math.floor(Date.now()/1000)+3600,sub:'https://patonar.github.io/brookvale-bins/'})));
 const sig=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,enc.encode(input));
 return 'vapid t='+input+'.'+b64(sig)+', k='+publicKey(jwk);
}
function pushFailure(stage,e,synthetic=false){
 const kind=['TypeError','AbortError','TimeoutError','DataError','OperationError','NotSupportedError','InvalidAccessError'].includes(e?.name)?e.name:'Error';
 // Only expose the raw diagnostic for our fixed, deliberately invalid test
 // endpoint, where no subscriber URL or keys are involved. Strip URLs and
 // long opaque strings regardless.
 const detail=synthetic&&typeof e?.message==='string'?' '+e.message.replace(/https?:\/\/[^\s]+/g,'[url]').replace(/[A-Za-z0-9_+=/.-]{32,}/g,'[redacted]').replace(/[\r\n]/g,' ').slice(0,180):'';
 return Object.assign(new Error('Test delivery failed: '+stage+' ('+kind+').'+detail),{status:502});
}
export async function send(sub,payload,jwk,{test=false,onReject=()=>{}}={}){
 let body,authorization;
 try{[body,authorization]=await Promise.all([encrypt(sub,payload),vapid(jwk,new URL(sub.endpoint).origin)]);}
 catch(e){throw pushFailure('encryption or VAPID signing',e);}
 const synthetic=test&&sub.endpoint==='https://web.push.apple.com/__brookvale_connectivity_check_invalid__';
 let r,request;
 const controller=new AbortController();
 const timeout=setTimeout(()=>controller.abort(),10000);
 try{
  try{request=new Request(sub.endpoint,{method:'POST',redirect:'manual',headers:{Authorization:authorization,'Content-Encoding':'aes128gcm','Content-Type':'application/octet-stream',TTL:test?'300':'14400',Urgency:'high'},body:body.buffer,signal:controller.signal});}
  catch(e){throw pushFailure('building push request',e,synthetic);}
  try{r=await fetch(request);}
  catch(e){throw pushFailure('connection to push provider',e,synthetic);}
 }finally{clearTimeout(timeout);}
 if(!r.ok){
  // Apple reports short machine-readable reason codes. Never expose arbitrary
  // provider bodies, subscription URLs, or encryption keys.
  let reason='';
  try{const data=await r.json();if(typeof data.reason==='string'&&/^[A-Za-z][A-Za-z0-9]{1,50}$/.test(data.reason))reason=data.reason;}catch{}
  onReject(reason);
 }
 return r.status;
}
