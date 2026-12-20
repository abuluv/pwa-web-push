export interface Env {
  ASSETS: Fetcher;
  BUCKET: R2Bucket;
  CI_API: string;
  CI_TOKEN: string;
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
    const res = await fetch(`${env.CI_API}/builds?limit=20`, { headers: { Authorization: `Bearer ${env.CI_TOKEN}` } });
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
