self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', event => {
  let title = 'Entropy Nexus';
  let body = '有新的節點通知';
  let tag = 'en-notify';
  let url = '/';
  if (event.data) {
    try {
      const data = event.data.json();
      if (typeof data.title === 'string' && data.title) title = data.title.slice(0, 60);
      if (typeof data.body === 'string' && data.body) body = data.body.slice(0, 120);
      if (typeof data.tag === 'string' && data.tag) tag = data.tag.slice(0, 60);
      if (typeof data.url === 'string' && data.url.startsWith('/') && !data.url.startsWith('//')) url = data.url;
    } catch { /* 格式異常時用預設通知文字 */ }
  }
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag,
      icon: '/icon-192.png?v=2',
      badge: '/icon-192.png?v=2',
      data: { url },
    }),
  );
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const raw = event.notification.data && event.notification.data.url;
  const target = typeof raw === 'string' && raw.startsWith('/') && !raw.startsWith('//') ? raw : '/';
  event.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of list) {
      if ('focus' in c) {
        await c.focus();
        return;
      }
    }
    if (self.clients.openWindow) await self.clients.openWindow(target);
  })());
});
