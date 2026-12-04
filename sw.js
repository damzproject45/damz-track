self.addEventListener('push', (event) => {
  const data = event.data ? event.data.json() : {
    title: 'DAMZ TRACK',
    body: 'Ada pembaruan baru di room!'
  };

  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: 'splash.jpeg',
      badge: 'splash.jpeg',
      vibrate: [200, 100, 200],
      tag: 'damz-track-notif',
      renotify: true
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ('focus' in client) return client.focus();
      }
      if (clients.openWindow) return clients.openWindow('/');
    })
  );
});