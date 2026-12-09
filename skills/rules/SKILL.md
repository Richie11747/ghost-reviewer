---
name: rules
description: Show the team review rules learned by ghost-reviewer, or manage them — mute or unmute a rule by id, or re-render rules.md after editing rules.json by hand.
argument-hint: "[mute <rule-id> | unmute <rule-id> | render]"
allowed-tools: Bash(node *) Read
---

# /ghost:rules

The CLI is `node "${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs"`. Arguments: `$ARGUMENTS`

- **No arguments:** run `node "${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs" rules --index` and show the active rules
  as a short numbered list (title, where it applies, how often it came up). Mention candidates only as a count,
  and that the full write-up with evidence is in `.claude/ghost/rules.md`.
- **`mute <id>`** / **`unmute <id>`:** run `node "${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs" mute <id>` (or `unmute`)
  and confirm the new status. If the id is unknown, show the index and ask which rule was meant.
  Muted rules stay in `rules.json` but are ignored by the edit hook and `/ghost:review`, and survive
  re-learning.
- **`render`:** run `node "${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs" render` after the user edited `rules.json`.

On a `ghost:` error, show it with its hint (no rules yet → suggest `/ghost:learn`).
Remind the user to commit `.claude/ghost/rules.json` and `rules.md` after changes so the team shares them.
