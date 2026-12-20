# Platform notes

Browser support moves. Before quoting a version number to a user as current, check it against MDN or the vendor's release notes; the facts below were true when this was written (December 2026).

## iPhone and iPad

- Web push needs iOS/iPadOS 16.4 or later **and** the site added to the Home Screen. A Safari tab has no `PushManager`. Since iOS 16.4, Chrome, Edge and Firefox on iOS can also add to Home Screen.
- The permission prompt only appears in response to a tap, inside the installed app. "Don't Allow" sticks for that installed app; the user has to change it in Settings, or remove and re-add the app.
- The installed app has its own storage, separate from Safari. Expect to sign in again the first time it opens, and to get a new subscription.
- Declarative web push (iOS 18.4 and later): a payload shaped `{ "web_push": 8030, "notification": { "title": ..., "navigate": ... } }` is displayed by the system without waking the service worker. `title` and `navigate` are required. Older versions hand the same JSON to the service worker's `push` event, which is why the service worker in `assets/sw.md` reads those fields.
- Notification options are limited: no action buttons, no custom images, and the icon is the app icon. `tag` and `body` work. `app_badge` in the declarative payload sets the icon badge.
- Push endpoints are on `*.push.apple.com`.

## Android

- Chrome, Edge, Samsung Internet, Firefox and Brave support push in a normal tab; installing is optional but makes notifications look like an app's.
- Chrome needs installable-manifest basics for the install prompt: name, `start_url`, `display`, a 192 and a 512 icon, served over HTTPS, with a service worker.
- Endpoints are on `fcm.googleapis.com` (Chromium browsers) or `updates.push.services.mozilla.com` (Firefox).
- `badge` should be a monochrome icon; a full-color one shows as a white square in the status bar.
- Devices without Google Play services have no Chromium push. Firefox still works.

## Desktop

- Chrome, Edge, Firefox and Safari (macOS 13 and later, no install or Apple developer account needed) all support the standard API. Safari 18.5 on macOS also displays declarative payloads without the service worker.
- Chrome and Edge on macOS and Linux only receive while the browser process is running. On Windows they can run in the background. Safari on macOS receives even when closed.
- Edge endpoints are on `*.notify.windows.com`.

## Behind a sign-in wall

- Link the manifest with `crossorigin="use-credentials"`.
- Inline icons as data URLs; browsers and the OS may fetch icons without cookies.
- The service worker script request does carry same-origin cookies. When the session expires, updates fail quietly until the user signs in again; already-installed workers keep running.
- An identity-provider redirect from inside an installed iOS app opens in a sheet and returns to the app when it lands back in scope. Test it once on a real phone; it is the step most likely to surprise.
- Push delivery itself does not pass through the wall at all. The push service talks to the device, not to your site.

## What push cannot do

- Run arbitrary background work. A push wakes the worker for a few seconds to show a notification.
- Arrive silently. Every push must show something.
- Guarantee timing. Delivery is usually seconds, but the OS may batch or delay under battery saver.
- Carry large data. About 4 KB encrypted; send an id and fetch the rest in the page.
