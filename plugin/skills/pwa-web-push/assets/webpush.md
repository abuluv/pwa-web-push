# webpush.ts

The sender: VAPID (RFC 8292) and aes128gcm (RFC 8291) on WebCrypto, with no dependencies. It runs on Cloudflare Workers, Supabase Edge Functions, Node 20+ and any other runtime with WebCrypto and fetch. Save it in the project's server code, for example `src/push/webpush.ts`.

```ts
// Web Push from a Worker, a browser or Node 20+: WebCrypto only, no dependencies.
// VAPID (RFC 8292) says who is sending; aes128gcm (RFC 8291) encrypts the message for one subscription.

export interface PushSubscriptionJSON {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface Vapid {
  publicKey: string; // base64url, the uncompressed P-256 point (65 bytes)
  privateJwk: JsonWebKey;
  subject: string; // mailto: or https: contact for the push service
}

export interface PushMessage {
  title: string;
  body?: string;
  url: string;
  tag?: string;
}

const te = new TextEncoder();
const ZERO = Uint8Array.of(0);
export const b64u = {
  enc: (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b as ArrayBuffer))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, ""),
  dec: (s: string) => Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0)),
};

function concat(...parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number) {
  const key = await crypto.subtle.importKey("raw", ikm as BufferSource, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: salt as BufferSource, info: info as BufferSource }, key, bytes * 8));
}

export async function generateVapidKeys(): Promise<{ publicKey: string; privateJwk: JsonWebKey }> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const raw = (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer;
  return { publicKey: b64u.enc(raw), privateJwk: (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey };
}

// The Authorization header: a 12-hour token signed with the VAPID key, scoped to the push service's origin.
export async function vapidHeader(endpoint: string, v: Vapid, now = Date.now()) {
  const part = (o: unknown) => b64u.enc(te.encode(JSON.stringify(o)));
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: v.subject })}`;
  const key = await crypto.subtle.importKey("jwk", v.privateJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, te.encode(unsigned));
  return `vapid t=${unsigned}.${b64u.enc(sig)}, k=${v.publicKey}`;
}

// Push services cap the encrypted body at 4096 bytes; the record header and tag take 103 of them.
export const MAX_PAYLOAD = 3900;

// One aes128gcm record. `fixed` pins the salt and sender key so the RFC 8291 example can be reproduced in a test.
export async function encryptPayload(sub: PushSubscriptionJSON, plaintext: Uint8Array, fixed?: { salt: Uint8Array; senderKeys: CryptoKeyPair }) {
  if (plaintext.length > MAX_PAYLOAD) throw new Error("push payload too large (" + MAX_PAYLOAD + " bytes max)");
  const uaPublic = b64u.dec(sub.keys.p256dh);
  const auth = b64u.dec(sub.keys.auth);
  const sender = fixed?.senderKeys ?? ((await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair);
  const uaKey = await crypto.subtle.importKey("raw", uaPublic as BufferSource, { name: "ECDH", namedCurve: "P-256" }, false, []);
  // Passed as a variable: Workers types spell the field $public and would reject the literal.
  const ecdh = { name: "ECDH", public: uaKey };
  const shared = new Uint8Array(await crypto.subtle.deriveBits(ecdh, sender.privateKey, 256));
  const senderPublic = new Uint8Array((await crypto.subtle.exportKey("raw", sender.publicKey)) as ArrayBuffer);
  const ikm = await hkdf(auth, shared, concat(te.encode("WebPush: info"), ZERO, uaPublic, senderPublic), 32);
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, concat(te.encode("Content-Encoding: aes128gcm"), ZERO), 16);
  const nonce = await hkdf(salt, ikm, concat(te.encode("Content-Encoding: nonce"), ZERO), 12);
  const key = await crypto.subtle.importKey("raw", cek as BufferSource, "AES-GCM", false, ["encrypt"]);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce as BufferSource }, key, concat(plaintext, Uint8Array.of(2)) as BufferSource));
  return concat(salt, Uint8Array.of(0, 0, 16, 0, senderPublic.length), senderPublic, sealed);
}

// Declarative Web Push: Safari (iOS 18.4+, macOS 18.5+) shows this without running any script, and a service worker elsewhere reads the same fields.
export const payloadFor = (m: PushMessage) => ({ web_push: 8030, notification: { title: m.title, body: m.body, navigate: m.url, tag: m.tag } });

// Exact host, or any subdomain when the entry starts with a dot.
const PUSH_HOSTS = ["fcm.googleapis.com", ".push.apple.com", ".push.services.mozilla.com", ".notify.windows.com"];
const isPushHost = (host: string) => PUSH_HOSTS.some((h) => (h.startsWith(".") ? host.endsWith(h) : host === h));

// A subscription's endpoint is a URL the browser hands us. Only real push services are accepted, so nobody can point the sender at another server.
export function validSubscription(s: unknown): s is PushSubscriptionJSON {
  const x = s as PushSubscriptionJSON | undefined;
  if (!x || typeof x.endpoint !== "string" || typeof x.keys?.p256dh !== "string" || typeof x.keys?.auth !== "string") return false;
  try {
    const u = new URL(x.endpoint);
    return u.protocol === "https:" && isPushHost(u.hostname) && b64u.dec(x.keys.p256dh).length === 65 && b64u.dec(x.keys.auth).length === 16;
  } catch {
    return false;
  }
}

export interface PushResult {
  ok: boolean;
  status: number;
  gone: boolean; // the browser dropped this subscription: delete it
}

// Never throws: a subscription whose key cannot be used is reported as gone, a network failure as a plain miss.
// An oversized message is the caller's bug, not the device's, so it is a 413 that keeps the subscription.
export async function sendPush(sub: PushSubscriptionJSON, m: PushMessage, v: Vapid, f: typeof fetch = fetch): Promise<PushResult> {
  const plain = te.encode(JSON.stringify(payloadFor(m)));
  if (plain.length > MAX_PAYLOAD) return { ok: false, status: 413, gone: false };
  let body: Uint8Array;
  try {
    body = await encryptPayload(sub, plain);
  } catch {
    return { ok: false, status: 0, gone: true };
  }
  try {
    const res = await f(sub.endpoint, {
      method: "POST",
      headers: { Authorization: await vapidHeader(sub.endpoint, v), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "43200", Urgency: "high" },
      body: body as BodyInit,
    });
    return { ok: res.status >= 200 && res.status < 300, status: res.status, gone: res.status === 404 || res.status === 410 };
  } catch {
    return { ok: false, status: 0, gone: false };
  }
}
```
