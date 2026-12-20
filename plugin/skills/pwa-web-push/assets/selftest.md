# push-selftest.mjs

The self-test. It is a tool for checking the work, not app code, so write it to a scratch folder outside the project. Run it with Node 22.18 or later, which loads `.ts` files directly, giving it the path of the project's sender and, optionally, of its routes.

```js
// Proves a web push sender is correct without a browser or a push service:
//   1. a decoder written with node:crypto (no shared code) opens what the sender encrypts;
//   2. the VAPID token verifies against the public key and carries sane claims;
//   3. the endpoint allowlist and the server routes behave.
// Run it with Node 22.18+, giving the path of the sender and, optionally, of the routes.
import { createDecipheriv, createECDH, hkdfSync, webcrypto } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [senderPath, routesPath] = process.argv.slice(2);
if (!senderPath) {
  console.error("give the path of webpush.ts, and optionally of server-routes.ts");
  process.exit(2);
}
const load = (p) => import(pathToFileURL(resolve(p)).href);
const { b64u, generateVapidKeys, sendPush, validSubscription } = await load(senderPath);
const routes = routesPath ? await load(routesPath) : null;
console.log(`testing ${senderPath}${routesPath ? ` and ${routesPath}` : ""}\n`);

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : `: ${detail}`}`);
};

// A browser's half of a subscription, with node:crypto only.
const ZERO = Buffer.alloc(1);
function device(host = "fcm.googleapis.com") {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = webcrypto.getRandomValues(new Uint8Array(16));
  const sub = { endpoint: `https://${host}/send/${b64u.enc(webcrypto.getRandomValues(new Uint8Array(12)))}`, keys: { p256dh: b64u.enc(ecdh.getPublicKey()), auth: b64u.enc(auth) } };
  const open = (body) => {
    const salt = body.subarray(0, 16);
    const idlen = body[20];
    const sender = body.subarray(21, 21 + idlen);
    const ikm = Buffer.from(hkdfSync("sha256", ecdh.computeSecret(sender), auth, Buffer.concat([Buffer.from("WebPush: info"), ZERO, ecdh.getPublicKey(), sender]), 32));
    const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.concat([Buffer.from("Content-Encoding: aes128gcm"), ZERO]), 16));
    const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.concat([Buffer.from("Content-Encoding: nonce"), ZERO]), 12));
    const sealed = body.subarray(21 + idlen);
    const d = createDecipheriv("aes-128-gcm", cek, nonce);
    d.setAuthTag(sealed.subarray(sealed.length - 16));
    const plain = Buffer.concat([d.update(sealed.subarray(0, sealed.length - 16)), d.final()]);
    return plain.subarray(0, plain.length - 1).toString("utf8");
  };
  return { sub, open };
}

const keys = await generateVapidKeys();
const vapid = { ...keys, subject: "mailto:owner@example.com" };
const phone = device("web.push.apple.com");
const sent = [];
let status = 201;
const fakeService = async (url, init) => (sent.push({ url, init }), new Response(null, { status }));

{
  const res = await sendPush(phone.sub, { title: "Order shipped", body: "Tap to track it 📦", url: "https://app.example/orders/7", tag: "order-7" }, vapid, fakeService);
  check("send reports success", res.ok && res.status === 201 && !res.gone);
  const h = sent[0].init.headers;
  const opened = JSON.parse(phone.open(sent[0].init.body));
  check("independent decoder reads the message", opened.web_push === 8030 && opened.notification.title === "Order shipped" && opened.notification.navigate === "https://app.example/orders/7" && opened.notification.body.includes("📦"), JSON.stringify(opened));
  check("headers are the ones push services require", h["Content-Encoding"] === "aes128gcm" && Number(h.TTL) > 0 && /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/.test(h.Authorization));
  const [, head, claims, sig] = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+),/.exec(h.Authorization);
  const pub = await crypto.subtle.importKey("raw", b64u.dec(keys.publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  check("token signature verifies with the public key", await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, b64u.dec(sig), new TextEncoder().encode(`${head}.${claims}`)));
  const c = JSON.parse(new TextDecoder().decode(b64u.dec(claims)));
  check("token is scoped to the push service and expires within a day", c.aud === "https://web.push.apple.com" && c.sub === vapid.subject && c.exp - Date.now() / 1000 > 3600 && c.exp - Date.now() / 1000 <= 86400, JSON.stringify(c));
  status = 410;
  check("410 means the subscription is gone", (await sendPush(phone.sub, { title: "x", url: "https://app.example/" }, vapid, fakeService)).gone);
  status = 201;
  const big = await sendPush(phone.sub, { title: "x".repeat(5000), url: "https://app.example/" }, vapid, fakeService);
  check("an oversized message fails without dropping the device", !big.ok && !big.gone, JSON.stringify(big));
}

check("accepts real push services", ["fcm.googleapis.com", "web.push.apple.com", "updates.push.services.mozilla.com", "wns2-by3p.notify.windows.com"].every((h) => validSubscription(device(h).sub)));
const fakes = [{ ...phone.sub, endpoint: "https://evil.example/x" }, { ...phone.sub, endpoint: "https://fcm.googleapis.com.evil.example/x" }, { ...phone.sub, endpoint: "http://fcm.googleapis.com/x" }, { ...phone.sub, endpoint: "https://169.254.169.254/" }, { endpoint: phone.sub.endpoint }, null];
check("rejects everything else", fakes.every((s) => !validSubscription(s)));

if (routes) {
  const { pushRoute, sendToAll } = routes;
  const m = new Map();
  const store = { get: async (k) => m.get(k) ?? null, put: async (k, v) => void m.set(k, v), delete: async (k) => void m.delete(k), keys: async (p) => [...m.keys()].filter((k) => k.startsWith(p)) };
  const call = (what, body, origin = "https://app.example", user = "u1") => pushRoute(new Request(`https://app.example/push/${what}`, { method: "POST", body: JSON.stringify(body), headers: { Origin: origin, "Content-Type": "application/json" } }), what, store, vapid, { id: user }, fakeService);
  check("subscribe refuses another site's request", (await call("subscribe", { subscription: phone.sub }, "https://evil.example")).status === 403 && m.size === 0);
  check("subscribe refuses a made-up endpoint", (await call("subscribe", { subscription: { ...phone.sub, endpoint: "https://evil.example/x" } })).status === 400 && m.size === 0);
  check("subscribe stores one record per device", (await call("subscribe", { subscription: phone.sub })).status === 200 && (await call("subscribe", { subscription: phone.sub })).status === 200 && m.size === 1);
  sent.length = 0;
  check("test button pings that device", (await call("test", { endpoint: phone.sub.endpoint })).status === 200 && sent.length === 1 && sent[0].url === phone.sub.endpoint);
  sent.length = 0;
  check("another user can't test or remove that device", (await call("test", { endpoint: phone.sub.endpoint }, undefined, "u2")).status === 404 && (await call("unsubscribe", { endpoint: phone.sub.endpoint }, undefined, "u2")).status === 404 && sent.length === 0 && m.size === 1);
  const remote = await pushRoute(new Request("https://fn.example/push/test", { method: "POST", body: JSON.stringify({ endpoint: phone.sub.endpoint }), headers: { Origin: "https://app.example" } }), "test", store, vapid, { id: "u1" }, fakeService, "https://app.example");
  check("routes on another origin accept the app's pages", remote.status === 200);
  if (routes.corsPreflight && routes.withCors) {
    const pre = (origin) => routes.corsPreflight(new Request("https://fn.example/push/subscribe", { method: "OPTIONS", headers: { Origin: origin } }), "https://app.example");
    const good = pre("https://app.example"), bad = pre("https://evil.example");
    check("preflight answers the app's origin only", good?.status === 204 && good.headers.get("Access-Control-Allow-Origin") === "https://app.example" && bad?.status === 403 && !bad.headers.get("Access-Control-Allow-Origin"));
    check("withCors adds the headers and keeps the status", (() => { const r = routes.withCors(new Response("x", { status: 418 }), "https://app.example"); return r.status === 418 && r.headers.get("Access-Control-Allow-Origin") === "https://app.example"; })());
  }
  const all = await sendToAll(store, { title: "Hello", url: "https://app.example/" }, vapid, fakeService);
  check("broadcast reaches it", all.sent === 1 && all.removed === 0);
  status = 410;
  const pruned = await sendToAll(store, { title: "Hello", url: "https://app.example/" }, vapid, fakeService);
  check("a gone device is pruned", pruned.removed === 1 && m.size === 0);
}

console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exit(failed ? 1 : 0);
```
