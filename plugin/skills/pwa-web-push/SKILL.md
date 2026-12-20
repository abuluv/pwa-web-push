---
name: pwa-web-push
description: Add push notifications to a web app or PWA, end to end, with no push library and no third-party service. Use this whenever someone wants a site, dashboard or PWA to notify a phone or desktop ("ping me when X finishes", "push notifications for my PWA", "notify my phone from a Worker / Edge Function / cron job", "make this installable and send alerts"), when replacing ntfy, Pushover, OneSignal or Firebase Cloud Messaging with native web push, and when debugging push that works on Android or desktop but not on iPhone, a subscribe call that fails, or notifications that stopped arriving. Ships a tested dependency-free sender (VAPID + aes128gcm on WebCrypto) that runs on Cloudflare Workers, Supabase Edge Functions and Node, plus the service worker, page script, server routes and a self-test.
---

# PWA web push

Web push has six parts. Most failed setups are missing one or have two that disagree, so build and check them in this order.

| # | Part | Where it lives | Start from |
|---|------|----------------|--------------------|
| 1 | Key pair (VAPID) | public key in the page, private key in a server secret | Step 1 below |
| 2 | Manifest + icons | served by the app | `assets/manifest.md` |
| 3 | Service worker | `/sw.js` at the site root | `assets/sw.md` |
| 4 | Page script + switch | any page the user visits | `assets/push-client.md` |
| 5 | Subscription storage + routes | server | `assets/server-routes.md` |
| 6 | Sender | server, wherever the event happens | `assets/webpush.md` |

Each file in `assets/` holds one source file as a fenced code block, under a heading with its file name and a line saying where it goes. Write each one into the project and adapt it; they are written to be read and edited. `server-routes.ts` imports `./webpush.ts` with the extension, which Workers builds, Supabase Edge Functions and Node 22.18+ resolve; change it if the project's TypeScript setup wants extensionless imports.

`assets/selftest.md` is a self-test for the sender and routes. It decrypts what the sender produces with an independent decoder and checks the token, the endpoint allowlist and the routes' security rules, so a pass means a real push service will accept the bytes. That matters because push services answer a wrong payload with a bare 4xx, or accept it and drop it, and neither tells you what was wrong. Write it to a scratch folder outside the project, since it is a tool and not app code. After adapting the files, run it with Node 22.18 or later, giving it the path of the project's sender and of its routes.

If an adapted file can't load in plain Node (path aliases, imports from the rest of the app), keep the sender and routes free of those, or run the test with the project's own runtime.

## Why no library

The usual `web-push` package depends on Node's `crypto` and `https` modules and does not run on Cloudflare Workers or other edge runtimes without shims. The protocol is small: one signed token (RFC 8292) and one encrypted record (RFC 8291). `assets/webpush.md` does both with `crypto.subtle` and `fetch` in about a hundred lines, with nothing to install or keep patched. If the project already uses `web-push` on a Node server and it works, leave it alone, and if it would rather depend on one of the newer WebCrypto-based push packages, that is fine too; only the sender changes, everything else in this skill still applies.

## Build order

### 1. Keys

The private key goes in a secret named `VAPID_PRIVATE_JWK`. Set `VAPID_PUBLIC_KEY` and `VAPID_SUBJECT` (a `mailto:` or `https:` contact, no spaces; Apple rejects a malformed one) as ordinary settings.

Treat the private key like a password: never paste it into chat, commit it, or write it to logs. Whatever a command prints or a tool returns ends up in the conversation transcript, so the private key must go from where it is made straight into the secret store. Pick the first route you can actually run:

1. **A code-execution tool on the hosting platform**, such as a Cloudflare API tool that runs JavaScript. Generate the pair there and write the secret in the same call, so the key never leaves the platform. For a Worker (it must have been deployed once, since secrets attach to a script):

   ```js
   async () => {
     const p = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
     const jwk = await crypto.subtle.exportKey("jwk", p.privateKey);
     await cloudflare.request({ method: "PUT", path: "/accounts/" + accountId + "/workers/scripts/WORKER_NAME/secrets", body: { name: "VAPID_PRIVATE_JWK", type: "secret_text", text: JSON.stringify(jwk) } });
     const raw = new Uint8Array(await crypto.subtle.exportKey("raw", p.publicKey));
     return { VAPID_PUBLIC_KEY: btoa(String.fromCharCode(...raw)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "") };
   }
   ```

   Return only the public key. Other platforms with a secrets API work the same way.
2. **Node 20 or later on a machine with the platform's CLI**: save this as a scratch `.mjs` file outside the project and run it with Node, giving it a path outside the repository for the private key. It prints only the public key and writes the private key to that file, readable only by the user. Load the file into the platform's secret store with its CLI by feeding the file to it on standard input (in PowerShell, pipe the file's contents in, since it can't redirect a file into a command), then delete the file.

   ```js
   import { writeFileSync } from "node:fs";
   const p = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
   writeFileSync(process.argv[2], JSON.stringify(await crypto.subtle.exportKey("jwk", p.privateKey)), { mode: 0o600, flag: "wx" });
   console.log("VAPID_PUBLIC_KEY=" + Buffer.from(await crypto.subtle.exportKey("raw", p.publicKey)).toString("base64url"));
   ```
3. **Neither**: give the user the route 2 script and steps to run on their own machine. Don't generate the key anywhere that would show it.

If every server that sends does not share the same pair, sends from the odd one out fail with 403.

Replacing the pair invalidates every existing subscription. Devices have to turn notifications on again.

### 2. Manifest and icons

Serve `manifest.webmanifest` with `display: "standalone"` and 192 and 512 pixel icons, and link it from every page. Give the maskable icon its own entry; one image marked `"any maskable"` gets cropped or padded badly somewhere. For Android's status bar, also make a white-on-transparent `badge` icon, and set both icon URLs at the top of `sw.js`. iPhone and iPad only offer push inside an installed Home Screen web app, and the manifest is what makes the installed app a real app.

If the site sits behind a sign-in wall (Cloudflare Access, basic auth, an auth proxy), two things break quietly:

- The manifest is fetched without cookies unless the link says `crossorigin="use-credentials"`.
- Icons may be fetched without cookies whatever you do, and come back as a login redirect. Embed them as `data:image/png;base64,...` URLs in the manifest and in `<link rel="apple-touch-icon">` instead of opening a public path. Allow `data:` in the CSP `img-src` if there is one.

### 3. Service worker

Serve the service worker from `assets/sw.md` at `/sw.js` with a JavaScript content type. Its location sets its scope, so `/static/sw.js` only covers `/static/`. It has two jobs: show a notification when a push arrives, and open the right page on tap.

Every push must show a notification. Browsers require `userVisibleOnly: true`, and Safari revokes a subscription that receives pushes without showing anything.

### 4. Page script and the switch

Use the page script from `assets/push-client.md` and the markup in its header comment. The rules it encodes:

- Ask for permission only from a tap on a button. A prompt on page load is ignored on iOS and teaches people to block it elsewhere. A "Don't Allow" is close to permanent, so the button should say what the user gets.
- Start with everything hidden and reveal by capability. On an iPhone in a Safari tab the push API does not exist, so the right message is how to add the app to the Home Screen, not "unsupported".
- Re-send the subscription to the server on every visit. Browsers rotate them and the server prunes dead ones.
- If `subscribe()` throws, an old subscription made with a different server key is usually in the way: unsubscribe it and try once more.

With a Content-Security-Policy, the page needs `script-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'`. Nothing here needs inline script.

### 5. Storage and routes

`assets/server-routes.md` has the three routes the page calls and a `sendToAll`, written against a four-method store so it fits R2, KV, D1, Postgres or a file. One record per device, keyed by a hash of the endpoint.

Three checks in there are security boundaries, so keep them when adapting:

- **Endpoint allowlist** (`validSubscription`). A subscription's endpoint is a URL the client supplies and your server will later POST to. Without the allowlist of real push service hostnames, the subscribe route lets anyone aim your server at any URL, including internal ones.
- **Origin check** on the POST routes. Session cookies ride along on cross-site requests, so only accept requests whose `Origin` is the app's own. When the routes run on a different origin from the pages (a Supabase Edge Function URL, an API subdomain), pass the app's origin as `pushRoute`'s last argument, answer the CORS preflight, and point `post()` in the page script at that URL with whatever auth header the backend expects.
- **Ownership** on test and unsubscribe. A signed-in user can only act on devices stored under their own id.

Also require a signed-in user on these routes and store who subscribed. A subscribe route open to the world lets strangers receive your notifications.

### 6. Sending

Call `sendPush(subscription, { title, body, url, tag }, vapid)` or `sendToAll(...)` from wherever the event happens. If the event happens on a machine that should not hold the private key (a home PC, a cron box), give the server a small token-protected `POST /push` route and have that machine call it.

`sendPush` never throws. It returns `{ ok, status, gone }`:

- `gone` (HTTP 404 or 410, or a key that cannot be used): delete the subscription. This is the only cleanup a push system needs.
- not `ok`, not `gone`: leave it and try again later. `sendToAll` returning `sent: 0` means nobody was reached, which a caller can use to retry instead of marking the event as delivered.
- status 413 from `sendPush` itself: the message is over the size limit. Nothing was sent and the subscription is kept; shorten the message.

Use `tag` so a newer notification about the same thing replaces the older one instead of stacking.

The payload is the declarative shape `{ "web_push": 8030, "notification": { "title", "body", "navigate", "tag" } }`. Browsers with declarative web push built in (Safari on iOS and iPadOS 18.4 and later, and on macOS from Safari 18.5) display it without running any script, which keeps working even if the service worker was evicted. Everywhere else the service worker reads the same fields. One format, both paths. Do not add `"mutable": true` unless the service worker really needs to rewrite the notification; without it there is no chance of a duplicate.

Keep the encrypted payload under about 3,900 bytes. Send ids and a short line of text, and let the page fetch the rest.

## Checking it works

1. The self-test passes against the project's own copies of the sender and routes.
2. Load the page in a desktop browser with DevTools open: no CSP errors, the service worker shows as activated, the switch appears.
3. Turn it on, press "Send a test". A notification within a few seconds proves parts 1 to 6 for that browser.
4. Repeat on the phone. For iPhone: add to Home Screen first, open from the icon, then turn it on there.
5. Trigger the real event and confirm the tap lands on the right page.

Headless browsers refuse notification permission and cannot reach push services, so automated browser tests can only cover the page logic with `Notification` and `PushManager` stubbed. Say so when reporting results; a real device is the only proof of delivery.

When something fails, read `references/troubleshooting.md`. It maps each symptom and status code to its cause. Platform differences (iOS versions, Android, desktop, what an installed app does with cookies) are in `references/platforms.md`.

## Reporting back

Tell the user which of the six parts are in place, what was verified and how, and what only they can verify on their own device. Name any step that needs their hands: installing to the Home Screen, tapping Allow, signing in again inside the installed app.
