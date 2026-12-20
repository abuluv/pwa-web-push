# PWA Web Push

A Claude skill that adds push notifications to a web app or PWA end to end, using only the browser's own Push API and the Web Push standards (RFC 8030, 8291, 8292). No push library to install and no third-party notification service to sign up for.

Ask Claude for something like "ping my phone when the nightly job finishes" or "add push notifications to this PWA", and it builds the six parts web push needs, in order: a VAPID key pair, the web app manifest, a service worker, a page switch that asks for permission the right way (and tells iPhone users to add the app to their Home Screen first, since iOS only allows push there), subscription storage with server routes, and the sender. It also knows how to debug the usual failures: push that works on Android but not iPhone, a `subscribe()` call that throws, a 403 from the push service, or notifications that quietly stopped arriving.

## What's inside

The plugin holds one skill, `skills/pwa-web-push/`, and only Markdown, JSON and one image. It ships no scripts or executables: all code is in fenced blocks that Claude writes into your project.

- `SKILL.md`: the build order and the rules that make each part work, including how to make the VAPID key pair so the private key never shows up in the chat.
- `assets/`: one Markdown file per source file Claude adapts for your project: `webpush.ts` (a dependency-free sender, VAPID plus aes128gcm on WebCrypto, about 120 lines), `server-routes.ts`, `sw.js`, `push-client.js` and `manifest.webmanifest`, plus `push-selftest.mjs`, which checks your adapted sender and routes against an independent decoder and the routes' security rules.
- `references/`: platform notes (iOS, Android, desktop, sign-in walls) and a troubleshooting table keyed by symptom and status code.

The sender runs on Cloudflare Workers, Deno, Bun and Node 20+. The self-test needs Node 22.18 or later.

## Use it

Install it from the Claude directory, then describe what you want notifications for. Claude reads your project, adapts the files to the platform you deploy to, and reports which of the six parts are in place, what it verified, and what only you can check on your own phone (adding to the Home Screen, tapping Allow).

## Data and network

The skill sends nothing anywhere and has no telemetry. While following it, Claude may run two things on your machine, both written out in the skill: a key generator that writes the private key to one file you name, and the self-test, which talks to a fake push service in memory and makes no network calls. With a code-execution tool for your hosting platform (such as Cloudflare's), Claude can instead generate the key there and save it straight into that platform's secret store.

The code it adds to your project does use the network, as web push requires: your server POSTs encrypted notifications to the browser vendors' push services (`fcm.googleapis.com`, `*.push.apple.com`, `*.push.services.mozilla.com`, `*.notify.windows.com`), and only to those, because the routes reject any other endpoint. Subscriptions are stored in your own storage, with the id of the signed-in user who made them. The VAPID private key stays in your platform's secret store.

## License

MIT. See `LICENSE`.
