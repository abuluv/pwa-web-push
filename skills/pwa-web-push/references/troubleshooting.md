# Troubleshooting web push

Find the symptom, check the cause in order. Most problems are a mismatch between two of the six parts rather than a bug in one.

## The switch never appears, or says unsupported

| Check | Cause |
|---|---|
| iPhone or iPad, opened in a Safari tab | Push only exists inside a Home Screen web app. Add to Home Screen, open from the icon. |
| iPhone below iOS 16.4 | No web push at all. |
| Page is `http://` (not localhost) | Service workers and push need HTTPS. |
| In-app browser (Instagram, Facebook, Gmail link preview) | These webviews have no push. Open in the real browser. |
| Console shows a CSP error for `/app.js` or `/sw.js` | Add `script-src 'self'` and `worker-src 'self'`. |
| Private or incognito window | Push is disabled or silently fails there. |

## Service worker does not register

- `/sw.js` returns HTML or a redirect (a login page, an SPA fallback route). It must return JavaScript with a JavaScript content type and status 200.
- It is served from a subfolder, so its scope does not cover the page.
- Behind a sign-in wall: the worker script request carries cookies for the same origin, but an expired session returns a login redirect and the update fails. Signing in again fixes it.

## `subscribe()` throws

| Error | Cause |
|---|---|
| `InvalidStateError` / "different applicationServerKey" | An older subscription made with another key exists. Unsubscribe it, subscribe again. The page script does this once automatically. |
| `NotAllowedError` | Permission is denied, or the call did not come from a user tap. |
| `InvalidAccessError` | The public key is not 65 bytes of base64url. Check for a truncated or standard-base64 value. |
| `AbortError` / "push service error" | The browser cannot reach its push service: corporate network, Brave with Google push services off, a de-Googled Android. |

## Subscribing works, the test send fails

| Status from the push service | Meaning |
|---|---|
| 201 / 200 / 202 | Accepted. If nothing shows, see the next section. |
| 400 | Malformed request. Missing `TTL` header, or a wrong `Content-Encoding`. |
| 401 / 403 | VAPID problem: the private key does not match the public key the device subscribed with, the token `aud` is not the endpoint's origin, `exp` is more than 24 hours out, or `sub` is malformed (Apple is strict: `mailto:you@example.com` with no space, or an `https:` URL). |
| 404 / 410 | The subscription is dead. Delete it; the device must subscribe again. |
| 413 | Payload over 4 KB. `sendPush` also returns 413 itself, without sending, for a message over 3,900 bytes. |
| 429 | Rate limited. Back off. |

A 403 right after rotating keys means devices still hold subscriptions for the old key. They have to turn notifications off and on.

If two servers send (for example a dashboard and a background job), both need the same key pair.

## The push service accepts it, nothing appears

- The service worker's `push` handler threw before `showNotification`. Wrap payload parsing in try/catch and always show something.
- The payload was encrypted wrongly. The push service cannot tell, it just forwards bytes, and the browser drops what it cannot decrypt. Run the self-test against the project's own sender, `node ${CLAUDE_SKILL_DIR}/scripts/selftest.mts path/to/webpush.ts`; if it passes, this is not the cause.
- Focus or Do Not Disturb is on, or notifications for the browser or the installed app are off in system settings.
- Android battery saver or a manufacturer's task killer delays delivery until the phone wakes. `Urgency: high` helps.
- Desktop Chrome or Edge fully quit (not just the window closed) on macOS and Linux: pushes wait until the browser runs again.
- The TTL ran out while the device was offline.

## It worked, then stopped

- The subscription was rotated or revoked and the server never learned. Re-send the subscription on every page load, and delete on 404/410.
- Safari revoked it because pushes arrived that showed no notification.
- The user cleared site data, or removed the Home Screen app on iOS (reinstalling makes a new, empty app: new permission prompt, new subscription).
- Keys were replaced on the server.
- iOS: seven days of not opening a Safari-tab site clears its storage, but installed Home Screen apps are exempt. Another reason to install.

## Duplicates

- Two subscriptions for the same device are stored (keying by something other than the endpoint). Key by a hash of the endpoint.
- The declarative payload has `"mutable": true` and the service worker also calls `showNotification` with a different tag.
- The event fires twice upstream. Give each notification a stable `tag` so a repeat replaces instead of stacks.

## Tapping the notification opens the wrong thing

- `navigate` (declarative) and `data.url` (service worker) must be absolute or resolved against the origin; a relative path with no base opens the start page.
- On iOS the URL must be inside the manifest `scope`, or it opens in a browser sheet over the app.
