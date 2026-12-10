---
name: enforce
description: Turn the team's learned rules into hard checks. Run the automatic checks on the current changes, install or remove the git pre-push hook that blocks pushes breaking enforced rules, set up the same check in CI (GitHub Actions), or pin a rule to enforced/advisory.
argument-hint: "[check | install [--force] | uninstall | status | ci | enforce <rule-id> | advise <rule-id> | measure]"
allowed-tools: Bash(node *) Read Write
---

# /ghost:enforce

The CLI is `node "${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs"` (below: `ghost`). Arguments: `$ARGUMENTS`.

Rules learned by `/ghost:learn` can carry an automatic check (a `forbid` or `require` regex). Checks run without
a model and only on what a change **adds**, so existing code never blocks anyone. A check is **enforced**
(error, blocks) when ≥ 95% of the matching existing files already satisfy it, otherwise **advisory** (warning).

- **No arguments or `check`:** run `ghost check` (add `--staged` or `--base <branch>` if the user said so) and
  show the output. Exit 1 = violations: offer to fix them (don't edit without a yes). Exit 0 with "no enforceable
  team rules yet": suggest `/ghost:learn --from-code`.
- **`install`:** run `ghost install-hook` (pass `--force` only if the user asked to keep an existing hook
  chained). Show the result in one or two sentences: every `git push` is now checked; `git push --no-verify`
  skips once; teammates install it themselves with `/ghost:enforce install`. On a `hook-exists` error, explain
  the two options from its hint and ask which one.
- **`uninstall`:** run `ghost uninstall-hook` and confirm.
- **`status`:** run `ghost hook-status` and `ghost rules --index`, then say whether pushes are protected, the hook
  version vs the CLI version (re-run install when they differ), and which rules are enforced vs advisory.
- **`ci`:** create `.github/workflows/ghost.yml` with the Write tool (ask before overwriting an existing file):

  ```yaml
  name: ghost
  on: pull_request
  permissions:
    contents: read
  jobs:
    team-rules:
      runs-on: ubuntu-latest
      steps:
        - uses: actions/checkout@v5
          with:
            fetch-depth: 0
        - uses: Richie11747/ghost-reviewer@v0
  ```

  It checks each PR's changes against the committed `.claude/ghost/rules.json` and annotates violations on the
  diff. Remind the user to commit `rules.json` and this workflow, and that pushing a workflow file needs a token
  with the `workflow` scope.
- **`enforce <id>` / `advise <id>`:** run `ghost enforce <id>` / `ghost advise <id>` (pins the severity so
  re-measuring won't change it) and confirm.
- **`measure`:** run `ghost measure` (re-measures every check against the current code) and show the table.

On any `ghost:` error, show it with its hint. Remind the user to commit `.claude/ghost/rules.json` after changes.
