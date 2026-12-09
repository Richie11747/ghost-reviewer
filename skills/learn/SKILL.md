---
name: learn
description: Learn this team's unwritten code review rules from the review comments on recently merged GitHub pull requests, and write them to .claude/ghost/rules.md and rules.json. Incremental on re-runs.
argument-hint: "[--prs N] [--full] [--repo owner/name]"
disable-model-invocation: true
allowed-tools: Bash(node *) Read Write Glob
---

# /ghost:learn

You are turning a team's PR review history into a short list of evidence-backed review rules.
A deterministic CLI does all GitHub access, noise filtering, merging and bookkeeping. Your job is only
the judgement: grouping comments into themes and naming them well.

The CLI is `node "${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs"` (below: `ghost`). Run it from the repository root.

## 1. Fetch

Run:

```
node "${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs" fetch $ARGUMENTS
```

It prints progress on stderr and a JSON summary on stdout. If it exits non-zero, show the user the
`ghost:` error and hint verbatim and stop. Do not try to work around missing `gh`, auth or GitHub remotes.

If `batches` is empty, nothing new needs clustering: say the rules are up to date (mention how many PRs
were checked) and skip to step 4.

## 2. Load existing rules

```
node "${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs" rules --index
```

This is the list of rule ids you must reuse when a comment fits an existing theme.

## 3. Cluster each batch, one at a time

For each batch file listed in `batches` (in order):

1. Read the batch file. Each entry is `[comment-id] PR#n @reviewer path`, the comment, then `|` lines of
   the code it was attached to.
2. Group the comments into **themes: recurring, generalizable conventions** the team enforces. Good themes:
   "Use `pytest.raises` as a context manager", "Public functions need type hints", "Don't log secrets".
   Not themes: one-off bug reports about specific logic, questions that were simply answered, merge/process
   chatter, praise. Leave those comments out entirely (it's fine to leave most comments out).
3. Prefer `update` of an existing rule id over `create`. Only create when no existing rule fits.
   Never create two rules for the same idea.
4. Write the result with the Write tool to `<clustersDir>/<batch-number>.json`, where `clustersDir` comes
   from the fetch summary (it is outside the repo on purpose: `.claude/` is a protected path):

```json
{
  "ops": [
    {
      "op": "create",
      "id": "kebab-case-id",
      "title": "Imperative rule, max ~60 chars",
      "description": "One or two sentences: what to do and why, phrased as the team's convention.",
      "globs": ["src/api/**/*.py"],
      "commentIds": ["c_123", "r_456"],
      "code": { "bad": "short snippet the reviewers objected to", "good": "what they asked for instead" }
    },
    { "op": "update", "id": "existing-rule-id", "commentIds": ["c_789"] }
  ]
}
```

   - `commentIds`: only ids that appear in this batch. Every id must genuinely express the rule.
   - `globs`: the files the rule applies to. Generalize from the comment paths (`src/api/**`, `**/*.py`,
     `tests/**`); use `["**"]` for repo-wide rules. Omit to let the CLI derive them.
   - `code`: include only when the `|` diff lines or a ```suggestion``` block let you derive a real
     bad/good pair (keep each under ~6 lines). Never invent APIs the code doesn't show.
   - Single-comment themes are allowed: they are stored as *candidates* and become active once a
     reviewer raises the same point again in a later run.

5. Merge it:

```
node "${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs" merge "<clustersDir>/<batch-number>.json" --batch "<batch-file>"
```

   If it reports a validation error, fix the JSON and run merge again. The merge is idempotent.
6. Before the next batch, re-run `rules --index` so new rules from this batch are reused.

Do not re-read batches you have already merged. If a batch has no themes, write `{"ops": []}` and merge it
anyway so it is marked done.

## 4. Report

Read `.claude/ghost/rules.md` and give the user a short summary:
- PRs scanned, comments kept vs filtered as noise (from the fetch summary),
- number of active rules and candidates,
- the top 5 rules by weight, each with its occurrence count and main reviewer,
- next steps: commit `.claude/ghost/rules.json` and `rules.md` so the whole team shares them; run
  `/ghost:review` before pushing; `/ghost:stats` for the team overview.
