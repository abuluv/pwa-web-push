// Makes a VAPID key pair. Prints only the public key; the private key goes to a file you name, never to the screen,
// so it does not end up in terminal scrollback or a chat transcript.
// Run:  node scripts/vapid-keys.mts .vapid-private.json      (Node 22.18+; Node 22.6 to 22.17: add --experimental-strip-types)
// Then load the file into your secret store (for example `wrangler secret put VAPID_PRIVATE_JWK < .vapid-private.json`) and delete it.
import { writeFile } from "node:fs/promises";
import { generateVapidKeys } from "../assets/webpush.ts";

const out = process.argv[2];
if (!out) {
  console.error("usage: node scripts/vapid-keys.mts <file for the private key>");
  process.exit(2);
}
const k = await generateVapidKeys();
await writeFile(out, JSON.stringify(k.privateJwk), { mode: 0o600, flag: "wx" });
console.log(`VAPID_PUBLIC_KEY=${k.publicKey}`);
console.log(`private key written to ${out} (set it as the VAPID_PRIVATE_JWK secret, then delete the file)`);
