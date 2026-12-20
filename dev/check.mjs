// Pulls every code block out of the plugin's Markdown and tests it, so the Markdown stays the only source.
// Run from the repo root: node dev/check.mjs   (Node 22.18+)
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const skill = join(dirname(fileURLToPath(import.meta.url)), "../plugin/skills/pwa-web-push");
const out = mkdtempSync(join(tmpdir(), "pwa-web-push-"));
const fences = (md) =>
  [...md.matchAll(/^( *)```(\w*)\n([\s\S]*?)^\1```$/gm)].map(([, indent, lang, code]) => ({
    lang,
    code: code.split("\n").map((l) => l.slice(indent.length)).join("\n"),
  }));

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : `: ${detail}`}`);
};

const files = {};
for (const f of readdirSync(join(skill, "assets")).filter((f) => f.endsWith(".md"))) {
  const md = readFileSync(join(skill, "assets", f), "utf8");
  const name = /^# (\S+)/m.exec(md)?.[1];
  const block = fences(md).at(-1);
  check(`assets/${f} has a file name and a code block`, !!name && !!block);
  if (!name || !block) continue;
  files[name] = join(out, name);
  writeFileSync(files[name], block.code);
}
console.log(`extracted ${Object.keys(files).join(", ")} to ${out}\n`);

check("manifest is valid JSON", (() => { try { return !!JSON.parse(readFileSync(files["manifest.webmanifest"], "utf8")).icons; } catch { return false; } })());
for (const js of ["sw.js", "push-client.js"]) {
  let ok = true;
  try { execFileSync(process.execPath, ["--check", files[js]], { stdio: "pipe" }); } catch { ok = false; }
  check(`${js} parses`, ok);
}

const wp = await import(pathToFileURL(files["webpush.ts"]).href);
const { vapidFrom } = await import(pathToFileURL(files["server-routes.ts"]).href);

// RFC 8291 section 5: public test vector, reproduced byte for byte. Kept here, outside the plugin folder.
{
  const as = wp.b64u.dec("BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8");
  const jwk = { kty: "EC", crv: "P-256", x: wp.b64u.enc(as.slice(1, 33)), y: wp.b64u.enc(as.slice(33)), d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", ext: true };
  const senderKeys = {
    privateKey: await crypto.subtle.importKey("jwk", jwk, { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]),
    publicKey: await crypto.subtle.importKey("raw", as, { name: "ECDH", namedCurve: "P-256" }, true, []),
  };
  const body = await wp.encryptPayload(
    { endpoint: "https://push.example.net/push/JzLQ3raZJfFBR0aqvOMsLrt54w4rJUsV", keys: { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" } },
    new TextEncoder().encode("When I grow up, I want to be a watermelon"),
    { salt: wp.b64u.dec("DGv6ra1nlYgDCS1FRnbzlw"), senderKeys },
  );
  check("sender matches the RFC 8291 example", wp.b64u.enc(body) === "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
}

// A key pair is usable if a token signed with the stored private key verifies with the printed public key.
const pairWorks = async (publicKey, privateJwkText) => {
  const v = vapidFrom({ VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_JWK: privateJwkText, VAPID_SUBJECT: "mailto:a@example.com" });
  if (!v) return false;
  const [, head, claims, sig] = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+),/.exec(await wp.vapidHeader("https://fcm.googleapis.com/fcm/send/x", v));
  const pub = await crypto.subtle.importKey("raw", wp.b64u.dec(publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, wp.b64u.dec(sig), new TextEncoder().encode(`${head}.${claims}`));
};

const skillMd = readFileSync(join(skill, "SKILL.md"), "utf8");
{
  const block = fences(skillMd).find((b) => b.code.includes("cloudflare.request"));
  let stored;
  const run = new Function("cloudflare", "accountId", `return (${block.code});`)({ request: async (o) => ((stored = o), { success: true }) }, "acct");
  const res = await run();
  check("platform key snippet returns only the public key", Object.keys(res).join() === "VAPID_PUBLIC_KEY" && !JSON.stringify(res).includes('"d"'));
  check("platform key snippet stores a working secret", stored?.body?.type === "secret_text" && (await pairWorks(res.VAPID_PUBLIC_KEY, stored.body.text)));
}
{
  const block = fences(skillMd).find((b) => b.code.includes("--input-type=module"));
  const keyFile = join(out, "vapid-private.json");
  // Run the snippet's JS with this Node rather than through bash, which on Windows is often WSL without Node.
  const js = /-e '\n([\s\S]*?)\n' \.vapid-private\.json/.exec(block.code)?.[1] ?? "";
  const printed = execFileSync(process.execPath, ["--input-type=module", "-e", js, keyFile], { encoding: "utf8" });
  const pub = /^VAPID_PUBLIC_KEY=([\w-]+)$/m.exec(printed)?.[1];
  check("shell key snippet prints only the public key", !!pub && !printed.includes('"d"'));
  check("shell key snippet writes a working private key", !!pub && (await pairWorks(pub, readFileSync(keyFile, "utf8"))));
  if (process.platform !== "win32") check("private key file is owner-only", (statSync(keyFile).mode & 0o777) === 0o600);
}

console.log("\nself-test from assets/selftest.md:");
try {
  execFileSync(process.execPath, [files["push-selftest.mjs"], files["webpush.ts"], files["server-routes.ts"]], { stdio: "inherit" });
} catch {
  failed++;
}

console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exit(failed ? 1 : 0);
