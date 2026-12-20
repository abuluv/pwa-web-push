---
tags: [skill-creator]
max_turns: 40
timeout_seconds: 900
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash]
---

my build dashboard is a cloudflare worker (files are here). it sits behind cloudflare access. the cron in src/index.ts already notices when a build finishes, I just want that to ping my iphone. don't want ntfy or pushover or any other service, just native push. set it up

Input files: package.json, wrangler.toml, src/index.ts, public/index.html
