/* Service Worker: مزامنة مبيعات الكروت المخزنة محلياً مع Firebase في الخلفية
   تعمل عند عودة الإنترنت حتى لو كان التطبيق مغلقاً (Background Sync) */
const DB_NAME = 'offline-sales-db';

function openIDB() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('queue')) d.createObjectStore('queue', { keyPath: 'cardId' });
      if (!d.objectStoreNames.contains('synced')) d.createObjectStore('synced', { keyPath: 'cardId' });
      if (!d.objectStoreNames.contains('config')) d.createObjectStore('config', { keyPath: 'key' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
function reqP(r) {
  return new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
}

async function syncSales() {
  const db = await openIDB();
  const cfg = await reqP(db.transaction('config', 'readonly').objectStore('config').get('cfg'));
  const items = await reqP(db.transaction('queue', 'readonly').objectStore('queue').getAll());
  if (!cfg || !cfg.databaseURL || items.length === 0) return;
  let failed = false;
  for (const item of items) {
    const base = `network_cards/${item.netCode}/${item.catKey}/${item.cardId}`;
    const updates = {};
    updates[base + '/status'] = 'sold';
    updates[base + '/soldAt'] = item.soldAt || Date.now();
    updates[base + '/soldBy'] = item.distPhone;
    updates[base + '/soldTo'] = item.consumerPhone;
    if (item.cardPrice !== undefined) updates[base + '/soldPrice'] = item.cardPrice;
    if (item.role) updates[base + '/soldRole'] = item.role;
    try {
      const resp = await fetch(cfg.databaseURL + '/.json', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates)
      });
      if (resp.ok) {
        const tx = db.transaction(['queue', 'synced'], 'readwrite');
        tx.objectStore('queue').delete(item.cardId);
        tx.objectStore('synced').put({ cardId: item.cardId, distPhone: item.distPhone, at: Date.now() });
        await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
      } else { failed = true; }
    } catch (e) { failed = true; }
  }
  if (failed) throw new Error('retry');   /* يعيد المتصفح المحاولة تلقائياً */
}

const SHELL = 'app-shell-v1';
self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(SHELL)
      .then(c => c.addAll(['./', 'index.html', 'manifest.json', 'icon-192.png', 'icon-512.png']).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k !== SHELL).map(k => caches.delete(k)))).then(() => self.clients.claim())
));
/* شبكة أولاً ثم الكاش: يفتح التطبيق بدون إنترنت، ويتحدث تلقائياً عند توفر الإنترنت */
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const cacheable = url.origin === self.location.origin || url.hostname === 'www.gstatic.com';
  if (!cacheable) return;
  e.respondWith(
    fetch(req).then(resp => {
      if (resp && (resp.ok || resp.type === 'opaque')) { const copy = resp.clone(); caches.open(SHELL).then(c => c.put(req, copy)).catch(() => {}); }
      return resp;
    }).catch(() => caches.match(req).then(r => r || (req.mode === 'navigate' ? caches.match('index.html') : undefined)))
  );
});
self.addEventListener('sync', e => { if (e.tag === 'sync-offline-sales') e.waitUntil(syncSales()); });
self.addEventListener('periodicsync', e => { if (e.tag === 'periodic-offline-sales') e.waitUntil(syncSales().catch(() => {})); });
