---
name: doctor
description: Check that ghost-reviewer is fully working in this repository (Node, git, gh login, GitHub remote and API quota, learned rules, interrupted learning, edit-hook speed) and explain how to fix anything that isn't.
allowed-tools: Bash(node *)
---

# /ghost:doctor

Run:

```
node "${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs" doctor
```

Show the table it prints unchanged. Then:

- If everything is ✅, say ghost-reviewer is ready and suggest the next useful command
  (`/ghost:learn` if there are no rules, otherwise `/ghost:review` or `/ghost:stats`).
- For each ❌ or ⚠️, give the fix in one line. Offer to run the fix yourself only when it is a ghost command
  (e.g. finishing an interrupted `/ghost:learn`). Never run `gh auth login` or install software for the user.
