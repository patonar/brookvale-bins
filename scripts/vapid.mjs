// Run once on your own trusted computer. Enter the printed JWK in the
// Cloudflare dashboard as an encrypted Worker secret VAPID_PRIVATE_JWK.
const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
console.log(JSON.stringify(await crypto.subtle.exportKey('jwk',keys.privateKey)));
