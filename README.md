<div align="center">

# 👻 ghost-reviewer

**Your senior reviewers' feedback, applied before you push.**<br>
A Claude Code plugin that learns your team's unwritten rules from GitHub PR reviews and from the code itself, with receipts, and makes Claude follow them.

[![ci](https://github.com/Richie11747/ghost-reviewer/actions/workflows/ci.yml/badge.svg)](https://github.com/Richie11747/ghost-reviewer/actions/workflows/ci.yml)
![license](https://img.shields.io/badge/license-MIT-blue)
![deps](https://img.shields.io/badge/runtime%20deps-0-brightgreen)
![runs locally](https://img.shields.io/badge/runs-100%25%20locally-purple)

<!-- DEMO GIF: record `/ghost:learn` → `/ghost:stats` → `/ghost:review`, save as docs/demo.gif and uncomment:
<img src="docs/demo.gif" alt="ghost-reviewer demo" width="760">
-->

</div>

---

Claude Code writes code that works, but it doesn't know that **your** team always wants `pytest.raises` as a
context manager, never logs request bodies, and keeps API handlers thin. So the seniors leave the same review
comments again and again. `CLAUDE.md` was supposed to fix that, but nobody keeps it up to date.

**ghost-reviewer reads what your reviewers actually wrote** in past PRs, turns it into a short list of
evidence-backed rules (*"raised 14× by @martin and @eva in 11 PRs"*), and puts them in front of Claude:

| | |
|---|---|
| 🧠 **`/ghost:learn`** | Mines review comments from the last N merged PRs, filters the noise, and has Claude group them into ranked rules → `.claude/ghost/rules.md` + `rules.json` |
| 🧬 **`/ghost:learn --from-code`** | Reads a stratified sample of your source files and learns the conventions the code already follows (your helpers, error handling, layering, test style), each backed by `file:line` evidence. Works offline, no PR history needed. `--all` does both |
| 🛡️ **`/ghost:enforce`** | Hard checks, no AI: rules get a `forbid`/`require` pattern, measured against your existing code, and the ones the code already follows **block** violations: right after Claude's edit, on `git push` (pre-push hook) and in CI (GitHub Action with inline annotations) |
| 🔍 **`/ghost:review`** | Checks your diff (vs. base branch, or staged) against the rules for the files you touched: `file:line`, rule, why, fix. Optionally *in the voice of* a specific reviewer |
| ✍️ **Edit hook** | When Claude is about to edit a file, the ≤5 most important rules for that path are slipped into its context. No network, ~90 ms |
| 👀 **`/ghost:review --pr 123`** | Same check on a teammate's open pull request, downloaded with `gh`: review it against the team's rules before you approve |
| 🗂️ **`/ghost:rules`** | List the learned rules, `mute`/`unmute` one, or re-render `rules.md` after hand edits |
| 🩺 **`/ghost:doctor`** | One command that checks Node, git, `gh` login, GitHub remote and API quota, learned rules, interrupted runs and hook speed, and tells you how to fix anything red |
| 📊 **`/ghost:stats`** | A shareable "what our reviewers keep saying" report: top themes, who cares about what, trends, hotspots |

## Try it in 60 seconds

You need [Claude Code](https://claude.com/claude-code), [`gh`](https://cli.github.com) (logged in via `gh auth login`), `git` and Node.js ≥ 18.

**1. Install**, inside Claude Code:

```
/plugin marketplace add Richie11747/ghost-reviewer
/plugin install ghost@ghost-reviewer
```

(Claude Code ≥ 2.1.275 can do both in one step: `/plugin install ghost --marketplace Richie11747/ghost-reviewer`.)

**2. Learn** your team's rules, in any repository hosted on GitHub:

```
/ghost:learn                 # from PR review history
/ghost:learn --from-code     # from the code itself (any git repo, offline)
/ghost:learn --all           # both
```

**3. Look**, then **use**:

```
/ghost:stats                 # the team overview, ready to paste into Slack
/ghost:review                # before you push
/ghost:review --as martin    # ...and hear it the way Martin would say it
/ghost:review --pr 482       # review a teammate's PR against the team rules
/ghost:doctor                # something off? one command checks everything
```

Commit `.claude/ghost/rules.json` and `rules.md`: now everyone on the team (and every Claude session) gets the
same rules. Re-run `/ghost:learn` every few weeks; it only processes new PRs.

**Without Claude Code** (scripts, CI, other editors), the deterministic CLI is on npm:

```
npx ghost-reviewer doctor
npx ghost-reviewer diff --base main   # changed lines + the learned rules that apply to them
npx ghost-reviewer stats
npx ghost-reviewer scan --only 'src/**'   # prepare code batches for learning
npx ghost-reviewer check --base main      # enforce: exit 1 on violations
```

Learning new rules needs the `/ghost:learn` skill (Claude does the clustering); everything that reads
`.claude/ghost/rules.json` works standalone.

## Example: `/ghost:stats` on a real project

Real output for [encode/httpx](https://github.com/encode/httpx): the last 200 merged PRs, 430 review comments in, 284 kept after noise filtering, 9 recurring rules.
Full learned rules: [examples/rules-encode-httpx.md](examples/rules-encode-httpx.md).

<details open>
<summary><b>/ghost:stats</b></summary>

### 👻 What encode/httpx reviewers keep saying

> **200** merged PRs · **284** human review comments from **21** reviewers (146 more filtered as noise: LGTMs, bots, author replies) · **9** recurring team rules · 2019-09-02 → 2026-11-26

#### 🔝 Top 9 things reviewers ask for

These 9 themes account for 14% of all review comments (all 9 rules: 14%).

| # | Theme | Mentions | PRs | Raised by | Trend |
|--:|---|---|--:|---|---|
| 1 | **Keep unrelated changes out of the PR**<br><sub>`**`</sub> | `████████████` 11 | 6 | @lovelydinosaur 5, @karpetrosyan 2 +3 | ↘ fading |
| 2 | **Test against the public API, not private modules**<br><sub>`tests/**/*.py`</sub> | `██████▌` 6 | 4 | @lovelydinosaur 4, @T-256 1 +1 | → steady |
| 3 | **Write CHANGELOG entries as sentences ending in (#PR)**<br><sub>`CHANGELOG.md`</sub> | `█████▌` 5 | 4 | @lovelydinosaur 3, @karpetrosyan 2 | → steady |
| 4 | **Deprecate with a warning, keep docs marked deprecated**<br><sub>`httpx/**/*.py`, `docs/**/*.md`</sub> | `████▍` 4 | 3 | @T-256 3, @lovelydinosaur 1 | ↘ fading |
| 5 | **Keep editor-specific entries out of .gitignore**<br><sub>`.gitignore`</sub> | `███▎` 3 | 2 | @zanieb 2, @lovelydinosaur 1 | 🆕 new |
| 6 | **Record user-visible changes in CHANGELOG**<br><sub>`CHANGELOG.md`, `pyproject.toml`</sub> | `███▎` 3 | 2 | @T-256 2, @lovelydinosaur 1 | ↗ rising |
| 7 | **Follow the docs' existing heading structure**<br><sub>`docs/**/*.md`</sub> | `███▎` 3 | 2 | @zanieb 2, @T-256 1 | ↘ fading |
| 8 | **Use `proxy=` / mounts instead of deprecated `proxies=`**<br><sub>`httpx/**/*.py`, `docs/**/*.md`</sub> | `███▎` 3 | 2 | @lovelydinosaur 2, @T-256 1 | ↘ fading |
| 9 | **Keep code comments accurate and next to their code**<br><sub>`httpx/**/*.py`</sub> | `██▏` 2 | 2 | @jkseppan 1, @T-256 1 | → steady |

#### 🧑‍⚖️ Who cares about what

| Reviewer | Comments | Most often asks for | Signature theme |
|---|--:|---|---|
| @lovelydinosaur | 105 | Keep unrelated changes out of the PR (5); Test against the public API, not private modules (4) | Test against the public API, not private modules (1.6× team avg) |
| @T-256 | 68 | Deprecate with a warning, keep docs marked deprecated (3); Record user-visible changes in CHANGELOG (2) | Deprecate with a warning, keep docs marked deprecated (3.0× team avg) |
| @sethmlarson | 19 | – | – |
| @zanieb | 18 | Keep unrelated changes out of the PR (2); Keep editor-specific entries out of .gitignore (2) | Keep editor-specific entries out of .gitignore (3.8× team avg) |
| @florimondmanca | 13 | – | – |
| @jhominal | 12 | – | – |
| @karpetrosyan | 12 | Keep unrelated changes out of the PR (2); Write CHANGELOG entries as sentences ending in (#PR) (2) | Write CHANGELOG entries as sentences ending in (#PR) (4.0× team avg) |
| @Zaczero | 8 | – | – |

#### 📈 Review comments per year

```
2019  █████████▋                      46
2020                                  0
2021  ▉                               4
2022  ████▎                           20
2023  ████████████▍                   59
2024  ██████████████████████████████  143
2025  █▎                              6
2026  █▎                              6
```

Trend: `▃▁▁▂▄█▁▁`

**Heating up:** Keep editor-specific entries out of .gitignore · Record user-visible changes in CHANGELOG

**Cooling down** (fewer reminders needed lately): Keep unrelated changes out of the PR · Deprecate with a warning, keep docs marked deprecated · Follow the docs' existing heading structure

#### 🔥 Hotspots

| Where | Review comments | Most common theme |
|---|--:|---|
| `httpx/` | 106 | Keep unrelated changes out of the PR |
| `(repo root)` | 41 | Write CHANGELOG entries as sentences ending in (#PR) |
| `docs/` | 30 | Use `proxy=` / mounts instead of deprecated `proxies=` |
| `tests/` | 29 | Test against the public API, not private modules |
| `docs/advanced/` | 13 | Follow the docs' existing heading structure |
| `.github/workflows/` | 7 | Keep unrelated changes out of the PR |

#### 💬 Straight from the reviews

> "I'm open to a proposal. My main reactions are that it doesn't belong in this pull request / limiting to the main branch is the standard pattern in all the repositories I work in.…"<br>— @zanieb in [#3460](https://github.com/encode/httpx/pull/3460#discussion_r1896147482) · _Keep unrelated changes out of the PR_

> "I've just noticed this accidentally snuck in a private import. @BERRADA-Omar would you be up for refactoring these tests? We can test this against public API using `httpx.Request()`. Eg..."<br>— @lovelydinosaur in [#3367](https://github.com/encode/httpx/pull/3367#discussion_r1829240738) · _Test against the public API, not private modules_

---

<sub>Generated by [ghost-reviewer](https://github.com/Richie11747/ghost-reviewer) on 2026-12-09. Rules: `.claude/ghost/rules.md`.</sub>

</details>

And `/ghost:review --as lovelydinosaur` on a branch that imports a private module in a test and adds `.idea` to `.gitignore` (excerpt):

```markdown
2. **tests/test_ghost_demo.py:1** · `tests-use-public-api`: Test against the public API, not private modules
   **Why:** **@lovelydinosaur would say:** "This snuck in a private import. We should always be testing against
   public API." `httpx._models` is private, and `Request` is available as `httpx.Request`. Raised 6× in 4 PRs,
   4 of them by @lovelydinosaur (e.g. PR #3367, PR #3312).
   **Fix:** request = httpx.Request("get", "https://example.org")

4. **.gitignore:13** · `no-editor-entries-in-gitignore`: Keep editor-specific entries out of .gitignore
   **Why:** `.idea` is a personal IDE folder; the project file only lists build and environment artifacts.
   Raised 3× in 2 PRs (@zanieb on PR #3312, @lovelydinosaur once).
   **Fix:** remove the `.idea` line and add it to your global gitignore.
```

## Enforcement: rules that actually check

Learned rules are guidance. Rules with an **automatic check** are enforced, deterministically, everywhere:

| Where | How | What happens on a violation |
|---|---|---|
| ✍️ While Claude edits | `PostToolUse` hook (part of the plugin, nothing to set up) | The edit is sent back to Claude with the rule and the line, so it fixes it right away |
| ⬆️ On `git push` | `/ghost:enforce install` adds a pre-push hook | The push stops with `file:line`, rule and fix hint. `git push --no-verify` skips once |
| ✅ In CI | `uses: Richie11747/ghost-reviewer@v0` (see below) | The job fails and the violations show up as annotations on the PR diff |
| 🖥️ Anywhere | `npx ghost-reviewer check` | Exit code 1 (0 = clean, 2 = ghost couldn't run) |

```
src/api/users.ts
    42  error    Return fail(...) from lib/result instead of throwing in a handler.  [handlers-return-result]
        │ throw new NotFoundError(id);

ghost check: 1 error, 0 warnings in 3 changed files (origin/main (merge-base 1a2b3c4d) + uncommitted + untracked)
```

**How a rule becomes enforceable.** While learning, Claude proposes a narrow regex for rules a pattern can
capture: `"forbid"` (an added line must not match) or `"require"` (a new file must match). ghost validates it
(compiles, can't match an empty string, no catastrophic backtracking) and **measures it against your existing
code**. Only a check that ≥ 95% of the matching files already satisfy is *enforced*; the rest are *advisory*
warnings. That keeps false positives out of your push path: a rule blocks only what the codebase itself
already agrees on. `ghost-reviewer measure` re-measures; `enforce <id>` / `advise <id>` pin a rule either way.

**Only new code is checked.** `forbid` looks at added lines, `require` at added files, so legacy code never
blocks a push and there is no baseline to maintain. Deliberate exceptions are visible in the code:

```python
data = pickle.loads(blob)  # ghost-ignore: no-pickle (trusted internal cache)
```

`ghost-ignore` on the line or the line above silences that rule there (no id: every rule);
`ghost-ignore-file: <rule-id>` anywhere in a file silences it for the file.

**CI** (`.github/workflows/ghost.yml`, or let `/ghost:enforce ci` write it):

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
        # with:
        #   fail-on: warning   # also fail on advisory rules
```

## How it works

```
                    ┌──────────────── deterministic CLI (Node, 0 deps) ────────────────┐
 /ghost:learn  ──▶  │ gh api graphql ──▶ noise filter ──▶ batches                      │
                    │  (paginated,         bots, LGTM,      grouped by directory       │
                    │   backoff,           PR-author                                   │
                    │   rate limits)       replies, ...                                │
                    └───────────────────────────────┬──────────────────────────────────┘
                                                    ▼
                                   Claude groups comments into themes
                                   (inside the slash command, no extra API keys)
                                                    ▼
                    ┌──────────────────────────────────────────────────────────────────┐
                    │ merge: validates, de-duplicates, recomputes every number from     │
                    │ evidence → rules.json (for tools) + rules.md (for humans)         │
                    └──────────────────────────────────────────────────────────────────┘
 /ghost:review ──▶  git diff vs merge-base ──▶ rules whose globs match ──▶ Claude reviews
 edit hook     ──▶  rules.json + glob match ──▶ top 5 rules as context (no network, no LLM)
 /ghost:stats  ──▶  rules.json (+ local cache) ──▶ markdown report
```

**Design principles**

- **Receipts, not vibes.** Every rule links to the PR comments it came from. Counts, reviewers, dates and
  ranking are computed by code from that evidence, never invented by the model.
- **Recurring, not one-off.** A theme becomes an *active* rule only after it came up in ≥ 2 different PRs.
  Single-PR themes wait as *candidates* until a reviewer raises them again.
- **Recent matters more.** Weight = Σ over comments of ½^(age / 180 days) × (1 + 0.5 × (reviewers − 1)).
- **Incremental.** Re-runs fetch only PRs merged since the last run and update existing rules instead of
  creating duplicates (same id or near-identical title → merged).
- **Never in the way.** The hook reads one JSON file, and on any error it does nothing.
- **The code counts too.** `--from-code` reads a stratified sample of tracked, hand-written source files
  (skipping vendored, generated, minified and build output, and whatever your linter/formatter configs already
  enforce). A convention becomes active once Claude cites it in ≥ 3 distinct files; every `file:line` is
  verified against what the scan actually read, and adds weight (0.25 per file, up to 20 files).

### `rules.json`

```jsonc
{
  "version": 1,
  "repo": "acme/api",
  "rules": [
    {
      "id": "api-validate-input-with-schema",
      "title": "Validate request bodies with a schema",
      "description": "Parse every request body with its pydantic model before use; never trust raw dicts.",
      "globs": ["src/api/**/*.py"],
      "weight": 14.2,              // recency-weighted, multi-reviewer bonus
      "occurrences": 11,
      "reviewers": [{ "login": "martin", "count": 7 }, { "login": "eva", "count": 4 }],
      "firstSeen": "2025-03-02", "lastSeen": "2026-11-20",
      "examples": [{ "pr": 412, "url": "https://github.com/acme/api/pull/412#discussion_r1", "reviewer": "martin",
                     "quote": "Please parse this with the model instead of indexing the dict." }],
      "code": { "bad": "user = body[\"user\"]", "good": "user = UserIn.model_validate(body)" },
      "evidence": [{ "id": "c_1", "pr": 412, "reviewer": "martin", "date": "2026-11-20", "path": "src/api/users.py" }],
      "codeEvidence": [{ "path": "src/api/orders.py", "line": 18, "snippet": "order = OrderIn.model_validate(body)" }],
      "status": "active"           // active | candidate | muted
    }
  ]
}
```

Edit it by hand if you like (then `/ghost:rules render` refreshes `rules.md`), or silence a rule with `/ghost:rules mute <id>` or
`"status": "muted"`. Muted rules survive re-learning.

## Configuration

Optional `.claude/ghost/config.json`:

```json
{
  "maxPrs": 200,
  "minOccurrences": 2,
  "hookMaxRules": 5,
  "baseBranch": null,
  "ignoreAuthors": ["release-manager"],
  "include": [],
  "exclude": ["**/package-lock.json", "**/dist/**"],
  "batchSize": 120,
  "minCodeFiles": 3,
  "scanMaxFiles": 300,
  "failOn": "error",
  "enforceThreshold": 0.95
}
```

| Key | Default | Meaning |
|---|---|---|
| `maxPrs` | `200` | Merged PRs to scan on the first run (`/ghost:learn --prs 500` overrides it) |
| `minOccurrences` | `2` | Distinct PRs a theme needs before it becomes an active rule |
| `hookMaxRules` | `5` | Rules injected per file by the edit hook |
| `baseBranch` | auto | Base for `/ghost:review` (auto: `origin/HEAD`, `main`, `master`) |
| `ignoreAuthors` | `[]` | Reviewers to ignore, on top of bots and PR authors |
| `include` / `exclude` | lockfiles, dist, vendor | Only learn from comments on matching paths |
| `batchSize` | `120` | Comments per clustering batch |
| `minCodeFiles` | `3` | Distinct files a convention learned from code needs before it becomes active |
| `scanMaxFiles` | `300` | Source files `--from-code` reads (a stratified sample when the repo is bigger) |
| `scanLinesPerFile` | `150` | Lines shown per file to Claude |
| `failOn` | `"error"` | `ghost check` fails on `error` (enforced rules), `warning` (any rule) or `never` |
| `enforceThreshold` | `0.95` | Share of existing matching files that must already pass a check before it blocks |

Command flags: `/ghost:learn [--prs N] [--full] [--repo owner/name]` · `/ghost:learn --from-code [--max-files N] [--only 'src/**']` · `/ghost:learn --all` ·
`/ghost:review [--staged] [--base <branch>] [--pr <number>] [--as <login>]` · `/ghost:enforce [check | install | uninstall | status | ci | enforce <id> | advise <id> | measure]` · `/ghost:doctor` · `/ghost:stats [--top N] [--out file.md]`.

## Privacy

- **Everything runs locally.** GitHub data is fetched with *your* `gh` session, straight from GitHub to your
  machine. There is no ghost-reviewer server, no telemetry and no extra API key.
- **The model is the one you already use.** Clustering and reviewing happen inside your Claude Code session,
  under your existing Claude Code data policy.
- **Raw comments never get committed.** They live in `.claude/ghost/cache/`, which is git-ignored
  automatically. `rules.json` keeps only short quotes, comment ids and links.
- The edit hook only reads a local file. No network, no model call.
- `--from-code` reads files on your disk only; excerpts go to Claude inside your session like any file Claude reads.

## FAQ

**Does it work with private repositories?**
Yes, if your `gh` login can read them. For SSO orgs, authorize the token (`gh auth refresh`).

**How long does `/ghost:learn` take?**
Fetching 200 PRs takes ~30 s (GraphQL, 10 PRs per request; PRs with very long review threads are fetched in full, page by page). Clustering depends on how much your team
comments: a few hundred comments is a few minutes of Claude time. Later runs only process new PRs.

**Will it burn through my GitHub rate limit?**
No: 200 PRs cost ~20 GraphQL requests out of 5,000/hour. It pauses at low limits, backs off on secondary
limits and halves the page size if GitHub times out on huge PRs.

**My team barely writes review comments.** (or: the repo isn't on GitHub)
Run `/ghost:learn --from-code`: it learns the conventions straight from the code, no PRs or `gh` needed. For
review history, try `--prs 1000`, or lower `minOccurrences` to `1` in the config.

**How is this different from a linter or CLAUDE.md?**
Linters enforce what someone already wrote down; ghost-reviewer finds what nobody wrote down. Unlike
CLAUDE.md it maintains itself, ranks rules by how often they come up, shows who cares, and only loads the
rules relevant to the file being edited.

**Doesn't the hook flood Claude's context?**
No. At most 5 rules (configurable), only the ones whose globs match the file, max ~2,000 characters, and
only once per file per session.

**Something doesn't work.**
Run `/ghost:doctor`. It checks every dependency and prints the exact fix.

**GitHub Enterprise? GitLab?**
GitHub.com today. GHES should be a small change (PRs welcome); GitLab would need a new fetcher.

**Why TypeScript and not Python?**
Node.js is already on nearly every machine that runs Claude Code, starts fast enough for a per-edit hook,
and lets us ship a single bundled file with zero runtime dependencies.

## Contributing

Issues and PRs welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). Quick start:

```bash
npm install && npm run check        # typecheck + build + tests
claude --plugin-dir .               # try your local copy
```

## License

[MIT](LICENSE)
