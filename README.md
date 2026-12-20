# pwa-web-push

A Claude plugin that adds native web push notifications to any web app or PWA, with no push library and no third-party service. The plugin itself, and its full description, is in [`plugin/`](plugin/README.md). That folder is what gets submitted to the Claude directory.

## Development

The plugin ships only Markdown: every source file is a fenced code block in `plugin/skills/pwa-web-push/assets/`. `dev/check.mjs` pulls each block back out and tests it, so the Markdown stays the single source:

```bash
node dev/check.mjs
```

It needs Node 22.18 or later. It checks the sender byte for byte against the worked example in RFC 8291, runs the bundled self-test against the extracted sender and routes, and runs both key-generation snippets from `SKILL.md` to confirm they print only the public key and store a working private key.

Eval cases live in `dev/evals/`, outside the plugin, because the directory refuses plugins whose text holds commands or tool grants, and test prompts are full of both. To run them with `claude plugin eval`, copy them into `plugin/evals/` (ignored by git) first:

```bash
cp -r dev/evals plugin/evals
claude plugin eval ./plugin --allow-tools Write,Edit,Bash
```

## License

MIT. See `LICENSE`.
