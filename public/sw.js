const CACHE='market-intel-v6';
const APP_SHELL=['/offline.html','/icon.svg'];
const isStatic=(url)=>url.pathname.startsWith('/_next/static/')||url.pathname.endsWith('.css')||url.pathname.endsWith('.js')||url.pathname.endsWith('.svg')||url.pathname.endsWith('.png')||url.pathname.endsWith('.webp')||url.pathname.endsWith('.ico');
self.addEventListener('install',event=>{event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(APP_SHELL)).then(()=>self.skipWaiting()))});
self.addEventListener('activate',event=>{event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',event=>{
 const request=event.request;if(request.method!=='GET')return;
 const url=new URL(request.url);if(url.origin!==self.location.origin||url.pathname.startsWith('/api/'))return;
 if(isStatic(url)){
  event.respondWith(caches.match(request).then(cached=>cached||fetch(request).then(response=>{if(response.ok)caches.open(CACHE).then(cache=>cache.put(request,response.clone()));return response})));
  return;
 }
 if(request.mode==='navigate'){
  // Never cache HTML documents: authenticated pages may contain account or trading data.
  // Use a generic reconnect screen only when the server cannot be reached.
  event.respondWith(fetch(request).catch(()=>caches.match('/offline.html')).then(response=>{
   if(response&&[502,503,504].includes(response.status))return caches.match('/offline.html').then(fallback=>fallback||response);
   return response;
  }));
 }
});
