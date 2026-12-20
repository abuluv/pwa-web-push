# server-routes.ts

The subscribe, unsubscribe and test routes the page calls, CORS helpers for routes on another origin, plus `sendToAll`, written against a four-method store so they fit R2, KV, D1, Postgres or a file. Save it next to `webpush.ts`.

```ts
// The three routes the page calls, plus sendToAll, written against a tiny key-value interface so they drop into a
// Cloudflare Worker (R2 or KV), a Supabase Edge Function, or any fetch-style handler. Wire `who` to your own sign-in check.
// The import keeps its .ts extension (Workers builds, Supabase Edge Functions and Node 22.18+ resolve it); match the project's convention.
import { sendPush, validSubscription, type PushMessage, type PushSubscriptionJSON, type Vapid } from "./webpush.ts";

export interface SubStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  keys(prefix: string): Promise<string[]>;
}

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

// CORS, for routes on another origin than the pages (an Edge Function URL, an API subdomain). Answer the
// preflight with corsPreflight before anything else, and pass every other response through withCors. Same-origin
// routes need neither. Add Access-Control-Allow-Credentials only if the page sends cookies across origins.
const corsHeaders = (appOrigin: string) => ({
  "Access-Control-Allow-Origin": appOrigin,
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Max-Age": "86400",
  Vary: "Origin",
});

export function corsPreflight(req: Request, appOrigin: string): Response | null {
  if (req.method !== "OPTIONS") return null;
  const ok = req.headers.get("Origin") === appOrigin;
  return new Response(null, { status: ok ? 204 : 403, headers: ok ? corsHeaders(appOrigin) : { Vary: "Origin" } });
}

export function withCors(res: Response, appOrigin: string): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(corsHeaders(appOrigin))) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

// One record per device, keyed by a hash of its endpoint so re-subscribing overwrites instead of piling up.
export async function subKey(endpoint: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return `push/${[...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 40)}.json`;
}

// POST /push/subscribe | /push/unsubscribe | /push/test, called by push-client.js. `who` is the signed-in user.
// `appOrigin` is where the pages live; pass it when these routes run on another origin (an Edge Function URL).
export async function pushRoute(req: Request, what: "subscribe" | "unsubscribe" | "test", store: SubStore, vapid: Vapid | undefined, who: { id: string }, f: typeof fetch = fetch, appOrigin = new URL(req.url).origin) {
  // Cookies ride along on cross-site POSTs, so only accept requests the app's own pages made.
  const origin = req.headers.get("Origin");
  if (!origin || origin !== appOrigin) return json({ error: "wrong origin" }, 403);
  const body = (await req.json().catch(() => ({}))) as { subscription?: unknown; endpoint?: unknown };
  if (what === "subscribe") {
    // validSubscription only lets real push services through. Without it this route is a way to make
    // your server POST to any URL a client names.
    if (!validSubscription(body.subscription)) return json({ error: "not a push subscription" }, 400);
    const s = body.subscription;
    await store.put(await subKey(s.endpoint), JSON.stringify({ endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth }, user: who.id, at: new Date().toISOString() }));
    return json({ ok: true });
  }
  if (typeof body.endpoint !== "string") return json({ error: "endpoint missing" }, 400);
  const key = await subKey(body.endpoint);
  const stored = await store.get(key);
  const rec = stored ? (JSON.parse(stored) as PushSubscriptionJSON & { user?: string }) : null;
  // Users can only test or remove their own devices.
  if (rec && rec.user !== who.id) return json({ error: "this device is not subscribed" }, 404);
  if (what === "unsubscribe") {
    if (rec) await store.delete(key);
    return json({ ok: true });
  }
  if (!rec) return json({ error: "this device is not subscribed" }, 404);
  if (!vapid) return json({ error: "push keys are not set" }, 503);
  const res = await sendPush(rec, { title: "Test notification", body: "Notifications reach this device.", url: `${appOrigin}/`, tag: "test" }, vapid, f);
  if (res.gone) await store.delete(key);
  return json({ ok: res.ok, status: res.status }, res.ok ? 200 : 502);
}

// Send to every stored device (filter by `user` for a multi-user app). Subscriptions the push service
// reports gone are deleted here; that pruning is the only cleanup a push system needs.
export async function sendToAll(store: SubStore, m: PushMessage, vapid: Vapid, f: typeof fetch = fetch, only?: (rec: { user?: string }) => boolean) {
  const out = { sent: 0, removed: 0, failed: 0 };
  for (const key of await store.keys("push/")) {
    try {
      const rec = JSON.parse((await store.get(key)) ?? "null") as (PushSubscriptionJSON & { user?: string }) | null;
      if (!validSubscription(rec)) {
        await store.delete(key);
        out.removed++;
        continue;
      }
      if (only && !only(rec)) continue;
      const res = await sendPush(rec, m, vapid, f);
      if (res.gone) {
        await store.delete(key);
        out.removed++;
      } else if (res.ok) out.sent++;
      else out.failed++;
    } catch {
      out.failed++;
    }
  }
  return out;
}

// Reads the three settings. Keep VAPID_PRIVATE_JWK a secret; the public key and subject are not sensitive.
export function vapidFrom(env: { VAPID_PUBLIC_KEY?: string; VAPID_PRIVATE_JWK?: string; VAPID_SUBJECT?: string }): Vapid | undefined {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_JWK || !env.VAPID_SUBJECT) return undefined;
  try {
    return { publicKey: env.VAPID_PUBLIC_KEY, privateJwk: JSON.parse(env.VAPID_PRIVATE_JWK) as JsonWebKey, subject: env.VAPID_SUBJECT };
  } catch {
    return undefined;
  }
}
```
