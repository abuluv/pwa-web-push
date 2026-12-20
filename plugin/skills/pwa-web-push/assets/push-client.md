# push-client.js

The page script for the notifications switch. Serve it as its own file (it needs no inline script), for example `/push-client.js`, and add the markup from its header comment to the page.

```js
// Page script for the notifications switch. No dependencies, no inline code, so it works under script-src 'self'.
//
// Markup it expects (everything starts hidden; the script reveals what this device can do):
//   <section data-push data-vapid="BASE64URL_PUBLIC_KEY">
//     <p data-say>Turn on scripts for this page to get notifications.</p>
//     <button type="button" data-on hidden>Turn on notifications</button>
//     <button type="button" data-test hidden>Send a test</button>
//     <button type="button" data-off hidden>Turn off</button>
//   </section>
// and CSS: [hidden] { display: none !important; }
//
// Server routes it calls (same origin, JSON): POST /push/subscribe {subscription}, /push/unsubscribe {endpoint}, /push/test {endpoint}.
(() => {
  const box = document.querySelector("[data-push]");
  if (!box) return;
  const line = box.querySelector("[data-say]");
  const on = box.querySelector("[data-on]"), test = box.querySelector("[data-test]"), off = box.querySelector("[data-off]");
  const say = (t) => { line.textContent = t; };
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  // On iPhone and iPad the push API only exists inside a Home Screen web app, so in a Safari tab the honest message is how to install.
  const HOME = "On iPhone, notifications only work from the Home Screen app. Tap Share, then Add to Home Screen, open the app from its icon, and turn them on there.";
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    say(ios && !standalone ? HOME : "This browser can't show notifications.");
    return;
  }
  const post = (path, body) => fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" });
  const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  let reg;
  const show = (sub) => {
    const blocked = Notification.permission === "denied";
    on.hidden = !!sub || blocked;
    test.hidden = !sub;
    off.hidden = !sub;
    say(sub ? "Notifications are on for this device." : blocked ? "Notifications are blocked for this site. Allow them in your browser or phone settings, then reload." : "Get a notification on this device.");
  };
  const subscribe = () => reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(box.dataset.vapid) });
  navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready).then(async (r) => {
    reg = r;
    const sub = await reg.pushManager.getSubscription();
    // Re-send on every visit: the server may have pruned it, and browsers rotate subscriptions.
    if (sub) post("/push/subscribe", { subscription: sub.toJSON() }).catch(() => {});
    show(sub);
  }).catch(() => say("Notifications could not start on this device."));
  // The permission prompt must come from a tap. Asking on page load is ignored on iOS and punished elsewhere.
  on.addEventListener("click", async () => {
    try {
      if ((await Notification.requestPermission()) !== "granted") return show(null);
      let sub;
      try { sub = await subscribe(); } catch (err) {
        // A subscription made with an older server key blocks a new one: drop it and retry once.
        const old = await reg.pushManager.getSubscription();
        if (old) await old.unsubscribe();
        sub = await subscribe();
      }
      const res = await post("/push/subscribe", { subscription: sub.toJSON() });
      if (!res.ok) throw new Error("not saved");
      show(sub);
    } catch (err) { say("That didn't work. Reload and try again."); }
  });
  test.addEventListener("click", async () => {
    const sub = await reg.pushManager.getSubscription();
    const res = sub && (await post("/push/test", { endpoint: sub.endpoint }));
    say(res && res.ok ? "Test sent. It should land in a few seconds." : "The test could not be sent.");
  });
  off.addEventListener("click", async () => {
    const sub = await reg.pushManager.getSubscription();
    if (sub) { await post("/push/unsubscribe", { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
    show(null);
  });
})();
```
