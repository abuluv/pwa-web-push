---
tags: [skill-creator]
max_turns: 40
timeout_seconds: 900
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash]
---

my build dashboard is a cloudflare worker, it sits behind cloudflare access. the cron already notices when a build finishes, I just want that to ping my iphone. don't want ntfy or pushover or any other service, just native push. set it up and write the files into this folder. the page is plain html in public/ (index.html loads /app.js).

src/index.ts:

```ts
export interface Env {
  ASSETS: Fetcher;
  BUCKET: R2Bucket;
  CI_API: string;
}

type Build = { id: string; repo: string; status: "running" | "passed" | "failed"; url: string };

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/api/builds") {
      const obj = await env.BUCKET.get("builds.json");
      return new Response(obj ? obj.body : "[]", { headers: { "Content-Type": "application/json" } });
    }
    return env.ASSETS.fetch(req);
  },

  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    const res = await fetch(`${env.CI_API}/builds?limit=20`);
    if (!res.ok) return;
    const builds = (await res.json()) as Build[];
    const prevObj = await env.BUCKET.get("builds.json");
    const prev = new Map(((prevObj ? await prevObj.json() : []) as Build[]).map((b) => [b.id, b.status]));
    for (const b of builds) {
      if (prev.get(b.id) === "running" && b.status !== "running") {
        // build finished: b.repo, b.status, b.url
        console.log(`build ${b.id} on ${b.repo} ${b.status}`);
      }
    }
    await env.BUCKET.put("builds.json", JSON.stringify(builds));
  },
};
```

wrangler.toml:

```toml
name = "build-watch"
main = "src/index.ts"
compatibility_date = "2025-12-01"

[assets]
directory = "./public"
binding = "ASSETS"

[[r2_buckets]]
binding = "BUCKET"
bucket_name = "build-watch"

[triggers]
crons = ["*/15 * * * *"]

[vars]
CI_API = "https://ci.internal.example/api"
```
