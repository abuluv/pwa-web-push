---
name: pwa-web-push
description: Add push notifications to a web app or PWA, end to end, with no push library and no third-party service. Use this whenever someone wants a site, dashboard or PWA to notify a phone or desktop ("ping me when X finishes", "push notifications for my PWA", "notify my phone from a Worker / Edge Function / cron job", "make this installable and send alerts"), when replacing ntfy, Pushover, OneSignal or Firebase Cloud Messaging with native web push, and when debugging push that works on Android or desktop but not on iPhone, a subscribe call that fails, or notifications that stopped arriving. Ships a tested dependency-free sender (VAPID + aes128gcm on WebCrypto) that runs on Cloudflare Workers, Supabase Edge Functions and Node, plus the service worker, page script, server routes and a self-test.
---

# PWA web push

Six parts, built and checked in this order. Most broken setups are missing one or have two that disagree.

| # | Part | Lives | Start from |
|---|------|-------|------------|
| 1 | VAPID key pair | public key in the page, private key in a server secret | Keys, below |
| 2 | Manifest + icons | served by the app | `assets/manifest.md` |
| 3 | Service worker | `/sw.js` at the site root | `assets/sw.md` |
| 4 | Page script + switch | any page | `assets/push-client.md` |
| 5 | Storage + routes | server | `assets/server-routes.md` |
| 6 | Sender | server, where the event happens | `assets/webpush.md` |

Each file in `assets/` holds one source file in a fenced block, with its name and where it goes. Write it into the project and adapt it. `server-routes.ts` imports `./webpush.ts` with the extension, which a default TypeScript config rejects unless `allowImportingTsExtensions` (with `noEmit`) is on; set it or drop the extension. The sender uses only WebCrypto and `fetch`, so it runs on Workers and edge runtimes where the `web-push` package doesn't. If the project already sends with a library that works, keep it; the rest still applies.

**Self-test.** Push services answer a malformed payload with a bare 4xx, or accept it and drop it silently, so don't trust the sender until it passes. Write `assets/selftest.md` to a scratch folder outside the project and, after adapting the files, run it with Node 22.18 or later on the project's sender and routes. It decrypts with an independent decoder and checks the token, the endpoint allowlist and the routes' security rules. If the adapted files can't load in plain Node (path aliases, imports from the app), run it with the project's own runtime, or report that only the originals were tested.

## 1. Keys

The private key goes in a secret named `VAPID_PRIVATE_JWK`; `VAPID_PUBLIC_KEY` and `VAPID_SUBJECT` (a `mailto:` or `https:` contact, no spaces; Apple rejects a malformed one) are ordinary settings. Every server that sends needs the same pair, or its sends fail with 403, and replacing the pair invalidates every subscription.

Anything code prints or a tool returns lands in the conversation transcript, so the private key must go from where it is made straight into the secret store. Use the first route you can actually run:

1. **A code-execution tool on the hosting platform**, such as a Cloudflare API tool that runs JavaScript. Generate the pair and write the secret in the same call, and return only the public key. For a Worker (deployed at least once, since secrets attach to a script):

   ```js
   async () => {
     const p = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
     const jwk = await crypto.subtle.exportKey("jwk", p.privateKey);
     await cloudflare.request({ method: "PUT", path: "/accounts/" + accountId + "/workers/scripts/WORKER_NAME/secrets", body: { name: "VAPID_PRIVATE_JWK", type: "secret_text", text: JSON.stringify(jwk) } });
     const raw = new Uint8Array(await crypto.subtle.exportKey("raw", p.publicKey));
     return { VAPID_PUBLIC_KEY: btoa(String.fromCharCode(...raw)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "") };
   }
   ```

   Other platforms with a secrets API work the same way.
2. **Node 20 or later on the user's machine**: write this to a scratch `.mjs` file outside the project and run it with Node, giving it a path outside the repository for the private key. It prints only the public key and writes the private key to that path, readable only by the user. Load that file into the platform's secret store, then remove it.

   ```js
   import { writeFileSync } from "node:fs";
   const p = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
   writeFileSync(process.argv[2], JSON.stringify(await crypto.subtle.exportKey("jwk", p.privateKey)), { mode: 0o600, flag: "wx" });
   console.log("VAPID_PUBLIC_KEY=" + Buffer.from(await crypto.subtle.exportKey("raw", p.publicKey)).toString("base64url"));
   ```
3. **Neither**: give the user route 2 to run on their own machine.

## 2. Manifest and icons

`display: "standalone"`, 192 and 512 pixel icons plus a separate maskable entry, linked from every page; iPhone and iPad only offer push inside an installed Home Screen web app. Set the app icon and a white-on-transparent Android badge at the top of `sw.js`.

Behind a sign-in wall (Cloudflare Access, basic auth, an auth proxy), two things break quietly:

- The manifest is fetched without cookies unless the link says `crossorigin="use-credentials"`.
- Icons can be fetched without cookies whatever you do, and get a login redirect back. Every icon must be a `data:` URL: in the manifest, the `apple-touch-icon` link and `sw.js` (allow `data:` in a CSP `img-src`). Don't serve them from paths behind the wall or ask for a bypass rule. If you can't produce the image data in this session, still write the `data:` URL slots and tell the user exactly which images to fill in.

## 3. Service worker and 4. page script

Serve `sw.js` at the root with a JavaScript content type; its path sets its scope. Every push must show a notification, or Safari revokes the subscription.

The page script asks for permission only from a tap. A "Don't Allow" is close to permanent, so the button should say what the user gets. In an iPhone Safari tab, where the push API doesn't exist, it explains how to add the app to the Home Screen instead of hiding the switch. Two of its rules are easy to lose when adapting: re-send the subscription on every visit (browsers rotate them and the server prunes dead ones), and when `subscribe()` throws, drop the old subscription (made with another key) and retry once. Under a CSP it needs `'self'` in `script-src`, `connect-src`, `worker-src` and `manifest-src`, and no inline script.

## 5. Storage and routes

`server-routes.ts` has the subscribe, unsubscribe and test routes and `sendToAll`, over a four-method store (R2, KV, D1, Postgres, a file), one record per device keyed by a hash of the endpoint. Require a signed-in user and store who subscribed; an open subscribe route lets strangers sign up for your notifications. Behind Cloudflare Access, get the user by verifying the `Cf-Access-Jwt-Assertion` token (signature against the team's public keys, audience, issuer, expiry): a Worker that serves static assets isn't handed Access's identity, and a plain email header can be forged on any route that skips Access. Keep its three security checks when adapting; hand-written versions tend to miss them:

- **Endpoint allowlist** (`validSubscription`). The endpoint is a URL the client supplies and your server will POST to. Without the allowlist, subscribe lets anyone aim your server at any URL, internal ones included.
- **Origin check** on the POST routes, because session cookies ride along on cross-site requests. When the routes live on another origin (an Edge Function URL, an API subdomain), answer the preflight with `corsPreflight`, pass every response through `withCors`, give `pushRoute` the app's origin as its last argument, and point `post()` in the page script at that URL with the backend's auth header. Without the preflight answer the browser blocks the whole exchange.
- **Ownership**: test and unsubscribe only act on the caller's own devices.

## 6. Sending

Call `sendPush(subscription, { title, body, url, tag }, vapid)` or `sendToAll(...)` where the event happens. A machine that shouldn't hold the private key (a home PC, a cron box) calls a token-protected `POST /push` route instead.

`sendPush` never throws; it returns `{ ok, status, gone }`. On `gone` (404 or 410, or a key that can't be used), delete the subscription: that is the only cleanup push needs. Any other failure: keep it and retry later; `sendToAll` returning `sent: 0` means nobody was reached. A 413 from `sendPush` itself means the message is over about 3,900 bytes, so nothing was sent and the subscription stays. Send ids and a short line, and let the page fetch the rest.

Give related notifications the same `tag` so a newer one replaces the older. The payload is declarative, `{ "web_push": 8030, "notification": { "title", "body", "navigate", "tag" } }`: Safari on iOS 18.4+ (macOS Safari 18.5+) shows it without running the service worker, and the service worker reads the same fields everywhere else. Leave out `"mutable": true` unless the worker must rewrite the notification; it opens the door to duplicates.

When a cron finds the event by comparing snapshots, also count items that show up already finished, or anything that starts and ends between two runs never notifies.

## Checking it works

1. The self-test passes on the project's own copies of the sender and routes.
2. In a desktop browser with DevTools open: no CSP errors, the worker is activated, the switch appears, and "Send a test" arrives within seconds.
3. On the phone. For iPhone: add to Home Screen, open from the icon, turn it on there.
4. Trigger the real event and check the tap lands on the right page.

Headless Chrome with notification permission granted can subscribe and get a push accepted by a real push service, which covers the server side. Automated Chrome may be handed a Google staging endpoint that the allowlist rightly rejects: test with a copy that allows it, never by loosening the shipped list. Only a real device proves delivery, and only an iPhone proves the iOS path; say which of these you did.

Symptoms and status codes are in `references/troubleshooting.md`; iOS, Android, desktop and sign-in-wall details are in `references/platforms.md`.

## Reporting back

Say which of the six parts are in place, what was verified and how, and which steps need the user's hands: adding to the Home Screen, tapping Allow, signing in again inside the installed app.
