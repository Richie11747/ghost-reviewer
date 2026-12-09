# Team review rules: encode/httpx

> Learned by [ghost-reviewer](https://github.com/Richie11747/ghost-reviewer) from 200 merged PRs and 284 human review comments. Generated 2026-12-09. Edit `rules.json` (or set `"status": "muted"`) to adjust; re-run `/ghost:learn` to update.

**9 active rules**, ranked by weight (recent comments from more reviewers count more).

### 1. Keep unrelated changes out of the PR

`keep-prs-focused` · weight **0.9** · 11 comments · @lovelydinosaur (5), @karpetrosyan (2), @zanieb (2) +2 more · 2023-05-26 → 2024-12-23

**Applies to:** `**`

Changes outside the PR's purpose (CI trigger tweaks, clean-ups, unrelated fixes) should be dropped and proposed separately, so each PR stays reviewable and focused.

Evidence:
- [PR #3460](https://github.com/encode/httpx/pull/3460#discussion_r1896147482) @zanieb: "I'm open to a proposal. My main reactions are that it doesn't belong in this pull request / limiting to the main branch is the standard pattern in all the repositories I work in.…"
- [PR #3315](https://github.com/encode/httpx/pull/3315#discussion_r1773623034) @karpetrosyan: "Is this changelog related to the current PR?"
- [PR #3022](https://github.com/encode/httpx/pull/3022#discussion_r1771466178) @lovelydinosaur: "@graingert Interesting... Can we progress that separately by opening a design discussion in `httpcore` for adding `pyopenssl` support?…"

### 2. Test against the public API, not private modules

`tests-use-public-api` · weight **0.38** · 6 comments · @lovelydinosaur (4), @T-256 (1), @zanieb (1) · 2023-12-13 → 2024-11-05

**Applies to:** `tests/**/*.py`

Tests should import and exercise `httpx.*` public API rather than private `httpx._module` internals, unless something is too expensive to reach through the public API.

Evidence:
- [PR #3367](https://github.com/encode/httpx/pull/3367#discussion_r1829240738) @lovelydinosaur: "I've just noticed this accidentally snuck in a private import. @BERRADA-Omar would you be up for refactoring these tests? We can test this against public API using `httpx.Request()`. Eg..."
- [PR #3312](https://github.com/encode/httpx/pull/3312#pullrequestreview-2331470749) @lovelydinosaur: "Brilliant, thanks. I've requested a change to the tests, let me know if needs any more explanation. (We should always be testing against public API.…"
- [PR #3064](https://github.com/encode/httpx/pull/3064#discussion_r1453218472) @lovelydinosaur: "Hrm. Is there a way around that allows us to test this against public API?"

### 3. Keep editor-specific entries out of .gitignore

`no-editor-entries-in-gitignore` · weight **0.21** · 3 comments · @zanieb (2), @lovelydinosaur (1) · 2024-09-25 → 2024-10-28

**Applies to:** `.gitignore`

Personal editor/IDE files (`.idea`, `.vscode/`) belong in your user-level gitignore; the project .gitignore only lists build and environment artifacts.

Avoid:

```
build/
dist/
.idea
```

Prefer:

```
build/
dist/
```

Evidence:
- [PR #3312](https://github.com/encode/httpx/pull/3312#discussion_r1775986713) @zanieb: "This probably belongs in your user-level `.gitignore` — there are no editor-specific ignore entries here."

### 4. Write CHANGELOG entries as sentences ending in (#PR)

`changelog-entry-format` · weight **0.18** · 5 comments · @lovelydinosaur (3), @karpetrosyan (2) · 2023-11-14 → 2024-12-03

**Applies to:** `CHANGELOG.md`

Each CHANGELOG entry is a full sentence describing the user-facing effect, placed under an Added/Changed/Fixed/Removed heading and ending with the PR number, e.g. `(#2938)`.

Avoid:

```
* Add missing type hints to few `__init__()` methods
```

Prefer:

```
### Added
* Add missing type hints to few `__init__()` methods. (#2938)
```

### 5. Record user-visible changes in CHANGELOG

`changelog-for-dependency-changes` · weight **0.16** · 3 comments · @T-256 (2), @lovelydinosaur (1) · 2023-10-13 → 2024-10-04

**Applies to:** `CHANGELOG.md`, `pyproject.toml`

User-visible changes such as dependency bumps, removals and new APIs need a CHANGELOG entry so they ship in the next release notes.

Evidence:
- [PR #3022](https://github.com/encode/httpx/pull/3022#discussion_r1788370724) @T-256: "Here is demo btw:"
- [PR #2885](https://github.com/encode/httpx/pull/2885#pullrequestreview-1676175592) @lovelydinosaur: "My suggestion here would be... * Either add `anyio` to the dependencies list, or use `httpcore[asyncio]`. * Add "update httpcore dependency" to the CHANGELOG.…"

### 6. Deprecate with a warning, keep docs marked deprecated

`deprecate-with-warning-and-docs` · weight **0.15** · 4 comments · @T-256 (3), @lovelydinosaur (1) · 2023-12-20 → 2024-10-28

**Applies to:** `httpx/**/*.py`, `docs/**/*.md`

When replacing an argument, keep the old one working with a deprecation warning and keep it documented with a *(deprecated)* note rather than removing it or hard-erroring.

Evidence:
- [PR #3370](https://github.com/encode/httpx/pull/3370#discussion_r1819083352) @T-256: "Perhaps it's better to keep these with `*(deprecated)*` tag?"
- [PR #3050](https://github.com/encode/httpx/pull/3050#discussion_r1452230760) @T-256: "At there, I'm more fan of what done for `proxies`: https://github.com/encode/httpx/blob/419d3a9d80d0c4072f6cb58eeb306148ae89e2e9/httpx/_client.py#L676-L681 So, what I can suggest at here is: 1.…"
- [PR #3009](https://github.com/encode/httpx/pull/3009#pullrequestreview-1790612539) @lovelydinosaur: "We might want to make it clear the `proxies=...` does still continue to work, but will raise a warning? Looking great, thanks."

### 7. Follow the docs' existing heading structure

`docs-consistent-headings` · weight **0.13** · 3 comments · @zanieb (2), @T-256 (1) · 2024-01-13 → 2024-10-28

**Applies to:** `docs/**/*.md`

Docs pages use the same heading levels and section naming style as the other pages (H2 sections, consistent titles) so the site reads uniformly.

Evidence:
- [PR #3370](https://github.com/encode/httpx/pull/3370#discussion_r1819057204) @T-256: "Consistency with other sections."
- [PR #3049](https://github.com/encode/httpx/pull/3049#discussion_r1451266566) @zanieb: "All of the other documents also use H2 headings instead of H3"

### 8. Use `proxy=` / mounts instead of deprecated `proxies=`

`use-proxy-not-proxies` · weight **0.11** · 3 comments · @lovelydinosaur (2), @T-256 (1) · 2023-10-12 → 2024-10-04

**Applies to:** `httpx/**/*.py`, `docs/**/*.md`

Code, CLI and docs should use the single `proxy=` argument (or `mounts` with `HTTPTransport(proxy=...)`) rather than the deprecated `proxies=` mapping.

Avoid:

```python
proxies = {"all": "http://127.0.0.1:8080/"}
with httpx.Client(proxies=proxies) as client:
```

Prefer:

```python
with httpx.Client(proxy="http://127.0.0.1:8080/") as client:
```

Evidence:
- [PR #2879](https://github.com/encode/httpx/pull/2879#discussion_r1422376520) @lovelydinosaur: "I'd suggest we use the variable name `mounts` here..."

### 9. Keep code comments accurate and next to their code

`keep-comments-accurate` · weight **0.09** · 2 comments · @jkseppan (1), @T-256 (1) · 2023-12-13 → 2024-10-08

**Applies to:** `httpx/**/*.py`

When code changes, update or move the comments that describe it; a comment must sit next to the code it explains and not describe behaviour that no longer applies.

Evidence:
- [PR #3335](https://github.com/encode/httpx/pull/3335#discussion_r1791997641) @T-256: "when `verify=False`, we actually don't load certifi. let's move this comment to down."
- [PR #2990](https://github.com/encode/httpx/pull/2990#discussion_r1424884213) @jkseppan: "Doesn't this comment become incorrect with this change?"

## Candidates (9)

Themes seen in a single PR so far. They become active when reviewers raise them in another PR.

- `pep604-optional-annotations`: Use `X | None` instead of `typing.Optional[X]` (httpx/**/*.py)
- `import-typing-unaliased`: Import `typing` as `typing`, not an alias (**/*.py)
- `lazy-first-match`: Find the first match lazily, don't build a list (httpx/**/*.py)
- `link-dont-duplicate-upstream-docs`: Link to upstream docs instead of copying lists (docs/**/*.md)
- `pin-dependency-ranges`: Pin runtime dependencies to a major-version range (pyproject.toml)
- `type-only-imports-under-type-checking`: Put type-only imports under `typing.TYPE_CHECKING` (httpx/**/*.py)
- `prefer-exact-assertions`: Assert exact values rather than substrings (tests/**/*.py)
- `relative-imports-within-package`: Use relative imports inside the httpx package (httpx/**/*.py)
- `tests-use-non-default-values`: Test config with non-default values (tests/**/*.py)
