# Contributing to ghost-reviewer

Thanks for helping! ghost-reviewer is small on purpose: a deterministic TypeScript CLI plus three Claude Code
skills and one hook. Contributions that keep it fast, dependency-free and trustworthy are very welcome.

## Setup

```bash
git clone https://github.com/Richie11747/ghost-reviewer
cd ghost-reviewer
npm install          # dev dependencies only: typescript, esbuild, @types/node
npm run check        # typecheck + tests + build
```

Requirements for development: Node.js ≥ 22.18 (tests run TypeScript directly via Node's type stripping).
The published plugin itself only needs Node ≥ 18, `git` and `gh`.

## Try your local copy in Claude Code

```bash
claude --plugin-dir /path/to/ghost-reviewer
```

Then run `/ghost:learn` inside any repository that has GitHub PR history.

## Layout

| Path | What |
|---|---|
| `src/github.ts` | GraphQL fetching via `gh api`, pagination, backoff, rate limits |
| `src/filter.ts` | Noise filter (bots, LGTMs, PR-author replies, ...) |
| `src/learn.ts` | `ghost fetch`: incremental state, pending queue, batches for Claude |
| `src/merge.ts` | Idempotent merge of Claude's clusters into `rules.json` |
| `src/diff.ts` | `ghost diff`: git diff parsing + rule scoping for `/ghost:review` |
| `src/hook.ts` | The PreToolUse hook (must stay < 200 ms, no network) |
| `src/stats.ts` | `/ghost:stats` markdown report |
| `skills/*/SKILL.md` | The prompts that drive Claude |
| `dist/` | Bundled output, **committed** so users need no install step |

## Ground rules

- **No runtime dependencies.** Everything is bundled by esbuild into `dist/`.
- **Rebuild `dist/` in the same PR** as source changes (`npm run build`). Reviewers check that it is up to date.
- **Deterministic code does the bookkeeping; Claude does the judgement.** Every number in `rules.json`
  is recomputed from evidence and never taken from model output.
- **The hook must never block an edit.** Any error is a silent no-op.
- Add tests for behaviour changes (`node --test`, see `test/`).

## Good first issues

- Support for GitHub Enterprise hosts (`GH_HOST`)
- More known bot accounts in `src/filter.ts`
- A `--since <date>` flag for `ghost fetch`
- Translations of rule summaries
