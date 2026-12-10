---
name: review
description: Check the current changes (diff against the base branch, staged changes, or a GitHub pull request by number) against the team's learned review rules from .claude/ghost/rules.json, before pushing. Use when the user asks for a ghost review, a pre-push review against team conventions, or "what would our reviewers say".
argument-hint: "[--staged] [--base <branch>] [--pr <number>] [--as <reviewer-login>]"
allowed-tools: Bash(node *) Read Grep Glob
---

# /ghost:review

You are reviewing the user's pending changes (or, with `--pr N`, someone's pull request) the way their own team reviews PRs, using rules learned from
the team's real review history. Each rule is backed by evidence (how often, by whom, in which PRs).

## 1. Get the review context

```
node "${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs" diff $ARGUMENTS
```

- On a `ghost:` error, show the error and hint and stop. If there are no rules, suggest `/ghost:learn`.
- `NO_CHANGES`: say there is nothing to review (and mention `--staged` / `--base`).
- `NO_MATCHING_RULES`: say no learned team rule applies to the changed files and list them. Stop.

The output lists the **rules in scope** (labelled R1, R2, ...) and, per changed file, the diff with
new-file line numbers in the left column (`+` added, ` ` context, `-` removed).

Then run the deterministic checks on the same changes (skip for `--pr`):

```
node "${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs" check $ARGUMENTS --fail-on never
```

Every violation it prints is a finding already (rule id, `file:line`, the offending line): include them all
in the output, marked "(automatic check)", and don't re-derive them. Exit code 2 means the check could not
run: mention it and continue.

## 2. Review

For each file, check only the **added or modified lines** (`+`) against **the rules listed for that file**.
If you need more context (e.g. whether input is validated earlier in the function), Read the file.
For `--pr` reviews the files may not be checked out locally: rely on the diff, and say so when context is missing.

Report a finding only when the change clearly violates a rule. A false positive costs more trust than a
missed nit. Do not report general code quality issues that no rule covers: this is the team-rules pass.

## 3. Output

```
## ghost review: <N> findings in <M> files

1. **path/to/file.py:42** · `rule-id`: Rule title
   **Why:** what in this line breaks the rule, and the team evidence ("raised 11× by @martin, e.g. PR #412").
   **Fix:**
   ```<lang>
   corrected code
   ```
```

Order findings by rule weight (most important first). Then one line: `Checked <K> rules on <F> files · clean: <files without findings>`.
If there are no findings, say so in one line and list which rules were checked.

### Reviewer voice (`--as <login>`)

If the context contains a **Reviewer voice** section, phrase each **Why** the way that reviewer writes in
the quoted comments (e.g. "**@martin would say:** ..."). Keep it short and respectful, keep the facts and
fix identical, and never invent opinions the rules and quotes don't support.

## 4. Offer to fix

End by asking whether to apply the fixes. Do not edit files unless the user says yes.
For `--pr` reviews, instead offer the findings as ready-to-paste PR review comments (one per finding, with the
`file:line`). Never post to GitHub yourself unless the user explicitly asks.
