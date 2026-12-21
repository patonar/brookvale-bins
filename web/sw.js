const CACHE='brookvale-__BUILD_ID__';
const FILES=['./','./__STYLE_FILE__','./__APP_FILE__','./collections.json','./manifest.webmanifest','./icon-192.png','./icon-512.png'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(FILES.map(f=>new Request(new URL(f,self.registration.scope),{cache:'reload'})))).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('brookvale-')&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
 const u=new URL(e.request.url);if(e.request.method!=='GET'||u.origin!==location.origin||!u.pathname.startsWith(new URL(self.registration.scope).pathname)||u.pathname.endsWith('.ics')||u.pathname.endsWith('.csv'))return;
 e.respondWith(fetch(e.request,{cache:e.request.mode==='navigate'?'no-cache':e.request.cache}).then(async r=>{if(r.ok&&(e.request.mode==='navigate'||FILES.some(f=>new URL(f,self.registration.scope).href===u.href))){const c=await caches.open(CACHE);await c.put(e.request,r.clone());}return r;}).catch(async()=>{const r=await caches.match(e.request);if(r){const h=new Headers(r.headers);h.set('X-Brookvale-Offline','1');return new Response(r.body,{headers:h,status:r.status});}if(e.request.mode==='navigate')return caches.match('./');return Response.error();}));
});
self.addEventListener('push',e=>{let p={title:'Brookvale Bins',body:'Check your next collection.'};try{p=e.data.json()}catch{}
 e.waitUntil((async()=>{let displayed=false;try{await self.registration.showNotification(p.title,{body:p.body,icon:new URL('icon-192.png',self.registration.scope).href,tag:p.tag||'brookvale',data:{url:self.registration.scope}});displayed=true}
 finally{if(p.tag?.startsWith('test-')){for(const client of await clients.matchAll({type:'window',includeUncontrolled:true})){if(client.url.startsWith(self.registration.scope))client.postMessage({type:'brookvale-test-received',displayed});}}}})());});
self.addEventListener('notificationclick',e=>{e.notification.close();e.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(async list=>{const c=list.find(c=>c.url.startsWith(self.registration.scope));return c?c.focus():clients.openWindow(self.registration.scope)}));});
