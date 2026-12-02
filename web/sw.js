const scope = new URL(self.registration.scope);
const shell = new URL('./', scope).href;
const cacheName = 'taskdesk-shell-v12';
const assets = [
  './', './index.html', './styles.css', './app.js', './lossless.js', './task-stream.js', './image-viewer.js', './version.js', './manifest.webmanifest',
  './studio-table.jpg', './icons/taskdesk-192.png', './icons/taskdesk-512.png',
];
const bindingCache = 'taskdesk-device-v1';
const bindingAddress = new URL('./_device', scope).href;
const api = scope.origin === 'https://web-j.escnsoft.com' ? 'https://api-erpapp.escnsoft.com/taskdesk' : '/taskdesk-api';
let pending = Promise.resolve();

// 将换绑、通知和角标操作串行化，避免账号切换与迟到消息交错。
function queue(operation) {
  const next = pending.then(operation);
  pending = next.catch(() => {});
  return next;
}

async function binding() {
  const cache = await caches.open(bindingCache);
  return (await cache.match(bindingAddress))?.json();
}

async function bind(value) {
  const previous = await binding();
  const cache = await caches.open(bindingCache);
  if (value?.id && value?.person) {
    if (previous?.id === value.id && previous?.person === value.person) return;
    await cache.put(bindingAddress, new Response(JSON.stringify(value)));
  } else {
    await cache.delete(bindingAddress);
  }
  for (const item of await self.registration.getNotifications()) item.close();
  await self.navigator.clearAppBadge?.();
}

async function stillActive(current) {
  // 本机绑定匹配后，再向服务端确认该设备会话仍有效。
  const response = await fetch(api + '/push/active/' + encodeURIComponent(current.id), {
    cache: 'no-store', signal: AbortSignal.timeout(4000),
  }).catch(() => null);
  if (response?.status === 404) {
    await bind(null);
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      client.postMessage({ type: 'taskdesk-revoked', binding: current.id, person: current.person });
    }
  }
  return response?.status === 204;
}

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(assets.map(asset => new Request(new URL(asset, scope), { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key.startsWith('taskdesk-shell-') && key !== cacheName).map(key => caches.delete(key))
  )).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  if (!assets.includes('./' + url.pathname.slice(scope.pathname.length))) return;
  event.respondWith(fetch(event.request).catch(async () => {
    const cached = await caches.match(event.request, { ignoreSearch: true });
    return cached || (event.request.mode === 'navigate' ? caches.match(shell) : Response.error());
  }));
});

self.addEventListener('message', event => {
  if (event.data?.type !== 'taskdesk-bind') return;
  event.waitUntil(queue(async () => {
    await bind(event.data.value);
    event.ports[0]?.postMessage(true);
  }));
});

self.addEventListener('push', event => {
  event.waitUntil(queue(async () => {
    let data;
    try { data = event.data?.json(); } catch { return; }
    const current = await binding();
    if (!current || !data?.binding || current.id !== data.binding || current.person !== data.person) return;
    if (!await stillActive(current)) return;
    const id = typeof data.taskId === 'string' && /^[a-z0-9-]{1,40}$/.test(data.taskId) ? data.taskId : '';
    const tag = 'taskdesk-' + data.binding + '-' + (data.eventId || id || 'test');
    const badge = Number.isSafeInteger(data.badge) && data.badge >= 0 ? data.badge : undefined;
    if ((await self.registration.getNotifications({ tag })).length) return;
    await self.registration.showNotification(data.title || 'TaskDesk 有新消息', {
      body: data.body || '打开 TaskDesk 查看。',
      icon: new URL('./icons/taskdesk-192.png', scope).href,
      tag,
      data: { id, binding: data.binding, person: data.person },
    });
    if (badge !== undefined && Number(data.stamped) >= Number(current.stamped || 0)) {
      const cache = await caches.open(bindingCache);
      await cache.put(bindingAddress, new Response(JSON.stringify({ ...current, stamped: data.stamped })));
      await self.navigator.setAppBadge?.(badge);
    }
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(queue(async () => {
    const data = event.notification.data;
    const current = await binding();
    if (!current || !data || current.id !== data.binding || current.person !== data.person) return;
    if (!await stillActive(current)) return;
    const destination = shell + (data.id ? '#/task/' + data.id : '#/');
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find(client => client.url.startsWith(shell));
    if (existing) {
      if (data.id) existing.postMessage({ type: 'taskdesk-open', ...data });
      return existing.focus();
    }
    return self.clients.openWindow(destination);
  }));
});
