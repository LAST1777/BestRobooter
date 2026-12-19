'use strict';
const cacheName='mon-robooter-v7-'+self.registration.scope;
const urls=['./','./index.html','./styles.css?v=7','./protocol.js?v=7','./app.js?v=7','./manifest.webmanifest']
  .map(path=>new URL(path,self.registration.scope).href);
self.addEventListener('install',event=>event.waitUntil((async()=>{
  const cache=await caches.open(cacheName);
  await cache.addAll(urls.map(url=>new Request(url,{cache:'reload'})));
  await self.skipWaiting();
})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  await caches.delete('mon-robooter-v6-'+self.registration.scope);
  await caches.delete('mon-robooter-v3-'+self.registration.scope);
  if ((await caches.keys()).includes('mon-robooter-v1')) {
    const old=await caches.open('mon-robooter-v1');
    const keys=await old.keys();
    await Promise.all(keys.filter(r=>r.url.startsWith(self.registration.scope)).map(r=>old.delete(r)));
    if (!(await old.keys()).length) await caches.delete('mon-robooter-v1');
  }
  await self.clients.claim();
})()));
self.addEventListener('fetch',event=>{
  const request=event.request;
  if (request.method!=='GET' || !urls.includes(request.url)) return;
  event.respondWith((async()=>{
    const cache=await caches.open(cacheName);
    try {
      const response=await fetch(request,{cache:'no-cache'});
      if (response.ok) {
        await cache.put(request,response.clone()).catch(()=>{});
        return response;
      }
      return (await cache.match(request)) || response;
    } catch (e) {
      return (await cache.match(request)) || Response.error();
    }
  })());
});
