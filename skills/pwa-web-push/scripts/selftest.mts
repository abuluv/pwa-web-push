// Proves the sender is correct without a browser or a push service:
//   1. it reproduces the worked example in RFC 8291 byte for byte;
//   2. a decoder written with node:crypto (no shared code) opens what it encrypts;
//   3. the VAPID token verifies against the public key and carries sane claims;
//   4. the endpoint allowlist and the server routes behave.
// Run:  node scripts/selftest.mts [path/to/webpush.ts] [path/to/server-routes.ts]
// With no paths it tests the bundled assets. Pass the project's adapted copies to test those instead.
// Needs Node 22.18+ (Node 22.6 to 22.17: add --experimental-strip-types).
import { createDecipheriv, createECDH, hkdfSync, webcrypto } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { SubStore } from "../assets/server-routes.ts";

const at = (arg: string | undefined, file: string) => (arg ? pathToFileURL(resolve(arg)).href : new URL(`../assets/${file}`, import.meta.url).href);
const { b64u, encryptPayload, generateVapidKeys, sendPush, validSubscription } = (await import(at(process.argv[2], "webpush.ts"))) as typeof import("../assets/webpush.ts");
const { pushRoute, sendToAll } = (await import(at(process.argv[3], "server-routes.ts"))) as typeof import("../assets/server-routes.ts");
console.log(`testing ${process.argv[2] ?? "bundled webpush.ts"} and ${process.argv[3] ?? "bundled server-routes.ts"}\n`);

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : `: ${detail}`}`);
};

// 1. RFC 8291, section 5.
{
  const as = b64u.dec("BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8");
  const jwk = { kty: "EC", crv: "P-256", x: b64u.enc(as.slice(1, 33)), y: b64u.enc(as.slice(33)), d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", ext: true };
  const senderKeys = {
    privateKey: await crypto.subtle.importKey("jwk", jwk, { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]),
    publicKey: await crypto.subtle.importKey("raw", as, { name: "ECDH", namedCurve: "P-256" }, true, []),
  } as CryptoKeyPair;
  const body = await encryptPayload(
    { endpoint: "https://push.example.net/push/JzLQ3raZJfFBR0aqvOMsLrt54w4rJUsV", keys: { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" } },
    new TextEncoder().encode("When I grow up, I want to be a watermelon"),
    { salt: b64u.dec("DGv6ra1nlYgDCS1FRnbzlw"), senderKeys },
  );
  check("matches the RFC 8291 example", b64u.enc(body) === "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
}

// A browser's half of a subscription, with node:crypto only.
function device(host = "fcm.googleapis.com") {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = webcrypto.getRandomValues(new Uint8Array(16));
  const sub = { endpoint: `https://${host}/send/${b64u.enc(webcrypto.getRandomValues(new Uint8Array(12)))}`, keys: { p256dh: b64u.enc(ecdh.getPublicKey()), auth: b64u.enc(auth) } };
  const open = (body: Uint8Array) => {
    const salt = body.subarray(0, 16);
    const idlen = body[20]!;
    const sender = body.subarray(21, 21 + idlen);
    const ikm = Buffer.from(hkdfSync("sha256", ecdh.computeSecret(sender), auth, Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), sender]), 32));
    const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
    const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
    const sealed = body.subarray(21 + idlen);
    const d = createDecipheriv("aes-128-gcm", cek, nonce);
    d.setAuthTag(sealed.subarray(sealed.length - 16));
    const plain = Buffer.concat([d.update(sealed.subarray(0, sealed.length - 16)), d.final()]);
    return plain.subarray(0, plain.length - 1).toString("utf8");
  };
  return { sub, open };
}

// 2 and 3.
const keys = await generateVapidKeys();
const vapid = { ...keys, subject: "mailto:owner@example.com" };
const phone = device("web.push.apple.com");
const sent: { url: string; init: RequestInit }[] = [];
let status = 201;
const fakeService = (async (url: string, init: RequestInit) => (sent.push({ url, init }), new Response(null, { status }))) as unknown as typeof fetch;
{
  const res = await sendPush(phone.sub, { title: "Order shipped", body: "Tap to track it 📦", url: "https://app.example/orders/7", tag: "order-7" }, vapid, fakeService);
  check("send reports success", res.ok && res.status === 201 && !res.gone);
  const h = sent[0]!.init.headers as Record<string, string>;
  const opened = JSON.parse(phone.open(sent[0]!.init.body as Uint8Array));
  check("independent decoder reads the message", opened.web_push === 8030 && opened.notification.title === "Order shipped" && opened.notification.navigate === "https://app.example/orders/7" && opened.notification.body.includes("📦"), JSON.stringify(opened));
  check("headers are the ones push services require", h["Content-Encoding"] === "aes128gcm" && Number(h.TTL) > 0 && /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/.test(h.Authorization!));
  const [, head, claims, sig] = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+),/.exec(h.Authorization!)!;
  const pub = await crypto.subtle.importKey("raw", b64u.dec(keys.publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  check("token signature verifies with the public key", await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, b64u.dec(sig!), new TextEncoder().encode(`${head}.${claims}`)));
  const c = JSON.parse(new TextDecoder().decode(b64u.dec(claims!)));
  check("token is scoped to the push service and expires within a day", c.aud === "https://web.push.apple.com" && c.sub === vapid.subject && c.exp - Date.now() / 1000 > 3600 && c.exp - Date.now() / 1000 <= 86400, JSON.stringify(c));
  status = 410;
  check("410 means the subscription is gone", (await sendPush(phone.sub, { title: "x", url: "https://app.example/" }, vapid, fakeService)).gone);
  status = 201;
  const big = await sendPush(phone.sub, { title: "x".repeat(5000), url: "https://app.example/" }, vapid, fakeService);
  check("an oversized message fails without dropping the device", !big.ok && !big.gone, JSON.stringify(big));
}

// 4.
check("accepts real push services", ["fcm.googleapis.com", "web.push.apple.com", "updates.push.services.mozilla.com", "wns2-by3p.notify.windows.com"].every((h) => validSubscription(device(h).sub)));
check("rejects everything else", ![{ ...phone.sub, endpoint: "https://evil.example/x" }, { ...phone.sub, endpoint: "https://fcm.googleapis.com.evil.example/x" }, { ...phone.sub, endpoint: "http://fcm.googleapis.com/x" }, { ...phone.sub, endpoint: "https://169.254.169.254/" }, { endpoint: phone.sub.endpoint }, null].some((s) => validSubscription(s)));
{
  const m = new Map<string, string>();
  const store: SubStore = { get: async (k) => m.get(k) ?? null, put: async (k, v) => void m.set(k, v), delete: async (k) => void m.delete(k), keys: async (p) => [...m.keys()].filter((k) => k.startsWith(p)) };
  const call = (what: "subscribe" | "unsubscribe" | "test", body: unknown, origin = "https://app.example", user = "u1") => pushRoute(new Request(`https://app.example/push/${what}`, { method: "POST", body: JSON.stringify(body), headers: { Origin: origin, "Content-Type": "application/json" } }), what, store, vapid, { id: user }, fakeService);
  check("subscribe refuses another site's request", (await call("subscribe", { subscription: phone.sub }, "https://evil.example")).status === 403 && m.size === 0);
  check("subscribe refuses a made-up endpoint", (await call("subscribe", { subscription: { ...phone.sub, endpoint: "https://evil.example/x" } })).status === 400 && m.size === 0);
  check("subscribe stores one record per device", (await call("subscribe", { subscription: phone.sub })).status === 200 && (await call("subscribe", { subscription: phone.sub })).status === 200 && m.size === 1);
  sent.length = 0;
  check("test button pings that device", (await call("test", { endpoint: phone.sub.endpoint })).status === 200 && sent.length === 1 && sent[0]!.url === phone.sub.endpoint);
  sent.length = 0;
  check("another user can't test or remove that device", (await call("test", { endpoint: phone.sub.endpoint }, undefined, "u2")).status === 404 && (await call("unsubscribe", { endpoint: phone.sub.endpoint }, undefined, "u2")).status === 404 && sent.length === 0 && m.size === 1);
  const remote = await pushRoute(new Request("https://fn.example/push/test", { method: "POST", body: JSON.stringify({ endpoint: phone.sub.endpoint }), headers: { Origin: "https://app.example" } }), "test", store, vapid, { id: "u1" }, fakeService, "https://app.example");
  check("routes on another origin accept the app's pages", remote.status === 200);
  const all = await sendToAll(store, { title: "Hello", url: "https://app.example/" }, vapid, fakeService);
  check("broadcast reaches it", all.sent === 1 && all.removed === 0);
  status = 410;
  const pruned = await sendToAll(store, { title: "Hello", url: "https://app.example/" }, vapid, fakeService);
  check("a gone device is pruned", pruned.removed === 1 && m.size === 0);
}

console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exit(failed ? 1 : 0);
