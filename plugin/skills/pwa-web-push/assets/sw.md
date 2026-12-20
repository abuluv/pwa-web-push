# sw.js

The service worker. Serve it at `/sw.js`, the site root, with a JavaScript content type; its location sets its scope.

```js
// Service worker for web push. Serve it from the site root (/sw.js) so its scope covers the whole app.
// The server sends the declarative JSON shape: { web_push: 8030, notification: { title, body, navigate, tag } }.
// Browsers with built-in declarative push show that themselves and never run this handler; everywhere else this does it.
// Set these to the app's icon URLs (data: URLs behind a sign-in wall). The badge is Android's status-bar icon:
// white on transparent, about 96px; a full-color one shows as a white square. Empty means none.
const ICON = "";
const BADGE = "";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let m = {};
  try { m = e.data.json(); } catch (err) {}
  const n = m.notification || {};
  // Always show something: a push that shows nothing can get the subscription revoked.
  e.waitUntil(self.registration.showNotification(n.title || "New activity", {
    body: n.body || "",
    tag: n.tag,
    data: { url: n.navigate || "/" },
    icon: ICON || undefined,
    badge: BADGE || undefined,
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "/", self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    // navigate() rejects for a window this worker doesn't control yet; focusing it still beats opening a second one.
    for (const c of list) if ("focus" in c) { if (c.navigate) c.navigate(url).catch(() => {}); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
```
