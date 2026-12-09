---
name: stats
description: Show a shareable overview of what this team's code reviewers keep asking for — top themes, who cares about what, trends over time and hotspots — from the rules learned by /ghost:learn.
argument-hint: "[--top N] [--out path.md]"
allowed-tools: Bash(node *) Read
---

# /ghost:stats

Run:

```
node "${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs" stats $ARGUMENTS
```

- On a `ghost:` error, show it with its hint and stop (no rules yet → suggest `/ghost:learn`).
- Otherwise output the markdown it prints **unchanged** (it is designed to be pasted into Slack, a PR or a
  README), then add at most three short sentences of your own observations: the single biggest theme, a
  notable reviewer specialisation, and one concrete suggestion (e.g. "the top 3 rules could be automated
  with a linter rule" or "consider adding rule X to CONTRIBUTING.md").
- Mention that the report was saved to `.claude/ghost/stats.md` (or the `--out` path).
