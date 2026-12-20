---
tags: [skill-creator]
max_turns: 40
timeout_seconds: 900
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash]
---

adding push notifications to my vite + react app, deployed on cloudflare pages at https://app.ledgerly.example. backend is supabase. the push routes should be a supabase edge function at https://abcdefghijklmnop.supabase.co/functions/v1/push and users sign in with supabase auth. write the edge function, the client side and the migration for storing subscriptions (postgres table with RLS). put everything in this folder.
