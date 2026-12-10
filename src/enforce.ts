import { chmodSync, copyFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkChange, checksFor, fromDiff, summarize, type CheckSummary, type Violation } from "./check.ts";
import { loadConfig } from "./config.ts";
import { collectDiff, collectRange, EMPTY_TREE, mergeBaseWith, showFile, type CollectedDiff } from "./diff.ts";
import { GhostError } from "./errors.ts";
import { run } from "./exec.ts";
import { loadRules, paths } from "./store.ts";
import type { Rule } from "./types.ts";
import { VERSION } from "./version.ts";

/**
 * `ghost check` and the git pre-push hook: deterministic enforcement of the team's rules on what a
 * change adds. Exit codes: 0 pass, 1 violations at the configured level, 2 ghost could not run.
 */

export type CheckMode =
  | { kind: "working"; base?: string | null }
  | { kind: "staged" }
  | { kind: "range"; from: string; to: string }
  | { kind: "pre-push"; stdin: string };

export interface CheckResult {
  what: string;
  violations: Violation[];
  summary: CheckSummary;
  failOn: "error" | "warning" | "never";
}

const ZERO = /^0+$/;

async function revExists(root: string, rev: string): Promise<boolean> {
  return (await run("git", ["cat-file", "-e", `${rev}^{commit}`], { cwd: root })).code === 0;
}

/**
 * The parent of the oldest commit that no remote-tracking branch contains: everything after it is new.
 * EMPTY_TREE when even the root commit is unpushed but remotes exist; null when there are no remote refs.
 */
async function firstUnpushedParent(root: string, sha: string): Promise<string | null> {
  const remotes = await run("git", ["for-each-ref", "--count=1", "--format=%(refname)", "refs/remotes"], { cwd: root });
  if (remotes.code !== 0 || !remotes.stdout.trim()) return null;
  const list = await run("git", ["rev-list", "--topo-order", "--reverse", sha, "--not", "--remotes"], { cwd: root });
  if (list.code !== 0) return null;
  const oldest = list.stdout.split("\n")[0]?.trim();
  if (!oldest) return sha; // everything is already on a remote: nothing new
  const parent = await run("git", ["rev-parse", "--verify", "--quiet", `${oldest}^`], { cwd: root });
  return parent.code === 0 ? parent.stdout.trim() : EMPTY_TREE;
}

/** What a push sends, from the lines git feeds the pre-push hook: `<local ref> <sha> <remote ref> <sha>`. */
async function collectPush(root: string, stdin: string, base: string | null): Promise<CollectedDiff & { to: string | null }> {
  const files = new Map<string, CollectedDiff["files"][number]>();
  const parts: string[] = [];
  let to: string | null = null;
  for (const line of stdin.split(/\r?\n/)) {
    const [, localSha, , remoteSha] = line.trim().split(/\s+/);
    if (!localSha || ZERO.test(localSha)) continue; // deleting a remote branch: nothing to check
    let from = remoteSha && !ZERO.test(remoteSha) && (await revExists(root, remoteSha)) ? remoteSha : null;
    // A new branch (or a remote commit we don't have): check only the commits no remote has yet.
    from ??= await firstUnpushedParent(root, localSha);
    from ??= await mergeBaseWith(root, localSha, base);
    // No way to tell what is new (e.g. the very first push): don't block on code that already exists.
    if (!from) {
      parts.push(`${localSha.slice(0, 8)} (first push, nothing to compare against)`);
      continue;
    }
    const diff = await collectRange(root, from, localSha);
    for (const f of diff.files) files.set(f.path, f);
    parts.push(diff.description);
    to = localSha;
  }
  return { description: parts.length ? `push ${parts.join(", ")}` : "push (nothing to check)", files: [...files.values()], to };
}

export async function runCheck(cwd: string, mode: CheckMode): Promise<CheckResult> {
  const top = await run("git", ["rev-parse", "--show-toplevel"], { cwd });
  if (top.code !== 0) throw new GhostError("not-a-repo", "Not inside a git repository.", "Run ghost-reviewer from your project folder.");
  const root = top.stdout.trim();
  const p = paths(root);
  const cfg = loadConfig(p);
  const rules: Rule[] = loadRules(p)?.rules ?? [];
  const enforceable = rules.filter((r) => r.status === "active" && r.check);

  const empty = (what: string): CheckResult => ({ what, violations: [], summary: summarize([], 0, enforceable.length), failOn: cfg.failOn });
  if (!enforceable.length) return empty(mode.kind === "pre-push" ? "push" : mode.kind);

  let diff: CollectedDiff;
  let contentAt: (path: string) => Promise<string | null>;
  if (mode.kind === "pre-push") {
    const push = await collectPush(root, mode.stdin, cfg.baseBranch);
    diff = push;
    contentAt = (path) => (push.to ? showFile(root, push.to, path) : Promise.resolve(null));
  } else if (mode.kind === "range") {
    diff = await collectRange(root, mode.from, mode.to);
    contentAt = (path) => showFile(root, mode.to, path);
  } else if (mode.kind === "staged") {
    diff = await collectDiff(root, { staged: true });
    contentAt = (path) => showFile(root, "", path);
  } else {
    diff = await collectDiff(root, { base: mode.base ?? cfg.baseBranch });
    contentAt = async (path) => {
      try {
        return readFileSync(join(root, path), "utf8");
      } catch {
        return null;
      }
    };
  }

  const violations: Violation[] = [];
  let checked = 0;
  for (const f of diff.files) {
    if (f.status === "deleted" || f.binary || f.path.startsWith(".claude/ghost/")) continue;
    if (!f.hunks.some((h) => h.lines.some((l) => l.type === "+"))) continue;
    checked++;
    if (!checksFor(f.path, enforceable).length) continue;
    const content = (await contentAt(f.path)) ?? undefined;
    violations.push(...checkChange(fromDiff(f, content), enforceable));
  }
  violations.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  return { what: diff.description, violations, summary: summarize(violations, checked, enforceable.length), failOn: cfg.failOn };
}

// ---------------------------------------------------------------------------
// git pre-push hook
// ---------------------------------------------------------------------------

export const HOOK_MARKER = "# ghost-reviewer pre-push hook";
const BUNDLE = "ghost-reviewer.mjs";

export function prePushScript(version: string): string {
  return `#!/bin/sh
${HOOK_MARKER} v${version}
# Checks the commits you push against the team rules in .claude/ghost/rules.json (no network, no AI).
# Skip once: git push --no-verify   (or: GHOST_SKIP=1 git push)
# Remove:    ghost-reviewer uninstall-hook   (or /ghost:enforce uninstall)
input=$(cat)
hooks_dir=$(dirname "$0")
if [ -x "$hooks_dir/pre-push.local" ]; then
  printf '%s\\n' "$input" | "$hooks_dir/pre-push.local" "$@" || exit $?
fi
[ "$GHOST_SKIP" = "1" ] && exit 0
if ! command -v node >/dev/null 2>&1; then
  echo "ghost-reviewer: node not found, skipping team rule checks" >&2
  exit 0
fi
printf '%s\\n' "$input" | node "$hooks_dir/${BUNDLE}" check --pre-push
status=$?
[ $status -eq 1 ] && exit 1
[ $status -ne 0 ] && echo "ghost-reviewer: checks could not run (exit $status); not blocking the push" >&2
exit 0
`;
}

export async function hooksDir(root: string): Promise<string> {
  const r = await run("git", ["rev-parse", "--git-path", "hooks"], { cwd: root });
  if (r.code !== 0) throw new GhostError("not-a-repo", "Not inside a git repository.");
  return resolve(root, r.stdout.trim());
}

export interface HookStatus {
  dir: string;
  installed: boolean;
  version: string | null;
  current: boolean;
  chained: boolean;
  foreign: boolean;
}

export async function hookStatus(root: string): Promise<HookStatus> {
  const dir = await hooksDir(root);
  const script = join(dir, "pre-push");
  const text = existsSync(script) ? readFileSync(script, "utf8") : "";
  const ours = text.includes(HOOK_MARKER);
  const version = ours ? (text.match(/pre-push hook v([\w.-]+)/)?.[1] ?? null) : null;
  return {
    dir,
    installed: ours && existsSync(join(dir, BUNDLE)),
    version,
    current: version === VERSION,
    chained: existsSync(join(dir, "pre-push.local")),
    foreign: Boolean(text) && !ours,
  };
}

/**
 * Installs the pre-push hook. The CLI bundle is copied next to it, so the hook works offline and keeps
 * working across plugin updates (re-run to upgrade). An existing foreign hook is kept as pre-push.local
 * and run first, but only with `force`.
 */
export async function installHook(root: string, cliBundle: string, force = false): Promise<HookStatus> {
  const dir = await hooksDir(root);
  const script = join(dir, "pre-push");
  const before = await hookStatus(root);
  if (before.foreign) {
    if (!force) {
      throw new GhostError(
        "hook-exists",
        `A pre-push hook already exists at ${script} (not ghost's).`,
        "Re-run with --force to keep it as pre-push.local and run it before ghost's check, or call `node .git/hooks/ghost-reviewer.mjs check --pre-push` from your hook manager.",
      );
    }
    renameSync(script, join(dir, "pre-push.local"));
  }
  copyFileSync(cliBundle, join(dir, BUNDLE));
  writeFileSync(script, prePushScript(VERSION), { encoding: "utf8" });
  chmodSync(script, 0o755);
  return hookStatus(root);
}

export async function uninstallHook(root: string): Promise<{ removed: boolean; restored: boolean }> {
  const dir = await hooksDir(root);
  const script = join(dir, "pre-push");
  const status = await hookStatus(root);
  if (status.foreign || !existsSync(script)) return { removed: false, restored: false };
  rmSync(script, { force: true });
  rmSync(join(dir, BUNDLE), { force: true });
  let restored = false;
  if (status.chained) {
    renameSync(join(dir, "pre-push.local"), script);
    restored = true;
  }
  return { removed: true, restored };
}
