import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { GhostError } from "./errors.ts";
import { run } from "./exec.ts";
import { matchAny, normalizePath } from "./glob.ts";
import { describeCheck, reviewerList } from "./render.ts";
import type { ReviewComment, Rule, RulesFile } from "./types.ts";

// ---------------------------------------------------------------------------
// Unified diff parsing
// ---------------------------------------------------------------------------

export interface DiffLine {
  type: "+" | "-" | " ";
  text: string;
  /** Line number in the new file (for "+" and " " lines). */
  newLine?: number;
}

export interface Hunk {
  header: string;
  lines: DiffLine[];
}

export interface FileDiff {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed";
  binary: boolean;
  hunks: Hunk[];
}

export function parseUnifiedDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  let cur: FileDiff | null = null;
  let hunk: Hunk | null = null;
  let newLine = 0;

  for (const raw of text.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (line.startsWith("diff --git ")) {
      const m = line.match(/^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/);
      cur = { path: m?.[2] ?? "", status: "modified", binary: false, hunks: [] };
      files.push(cur);
      hunk = null;
      continue;
    }
    if (!cur) continue;
    if (!hunk) {
      if (line.startsWith("new file mode")) cur.status = "added";
      else if (line.startsWith("deleted file mode")) cur.status = "deleted";
      else if (line.startsWith("rename to ")) {
        cur.status = "renamed";
        cur.path = line.slice("rename to ".length);
      } else if (line.startsWith("+++ ")) {
        const p = line.slice(4);
        if (p !== "/dev/null") cur.path = p.replace(/^"?b\//, "").replace(/"$/, "");
      } else if (line.startsWith("Binary files ")) cur.binary = true;
    }
    const h = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (h) {
      newLine = Number(h[1]);
      hunk = { header: line, lines: [] };
      cur.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    if (line.startsWith("+")) hunk.lines.push({ type: "+", text: line.slice(1), newLine: newLine++ });
    else if (line.startsWith("-")) hunk.lines.push({ type: "-", text: line.slice(1) });
    else if (line.startsWith(" ")) hunk.lines.push({ type: " ", text: line.slice(1), newLine: newLine++ });
    else if (line === "") {
      // A trailing empty line ends the diff; inside a hunk git always prefixes context with " ".
    }
  }
  return files.filter((f) => f.path);
}

/** Represents an untracked file as an all-added diff. */
export function untrackedAsDiff(path: string, content: string): FileDiff {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return {
    path: normalizePath(path),
    status: "added",
    binary: false,
    hunks: [{ header: `@@ -0,0 +1,${lines.length} @@ (untracked)`, lines: lines.map((text, i) => ({ type: "+", text, newLine: i + 1 })) }],
  };
}

// ---------------------------------------------------------------------------
// Collecting the diff from git
// ---------------------------------------------------------------------------

const DIFF_FLAGS = ["-U3", "--no-color", "--no-ext-diff", "--find-renames"];

async function git(root: string, args: string[]): Promise<string | null> {
  const res = await run("git", args, { cwd: root });
  return res.code === 0 ? res.stdout : null;
}

export async function resolveBase(root: string, explicit: string | null): Promise<string> {
  const candidates: string[] = [];
  if (explicit) candidates.push(explicit);
  else {
    const originHead = (await git(root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]))?.trim();
    if (originHead) candidates.push(originHead);
    candidates.push("origin/main", "origin/master", "main", "master");
  }
  for (const c of candidates) {
    if ((await git(root, ["rev-parse", "--verify", "--quiet", `${c}^{commit}`])) !== null) return c;
  }
  throw new GhostError(
    "no-base",
    explicit ? `Base branch "${explicit}" does not exist.` : "Could not detect the base branch (tried origin/HEAD, main, master).",
    'Pass --base <branch>, use --staged, or set "baseBranch" in .claude/ghost/config.json.',
  );
}

export interface CollectedDiff {
  description: string;
  files: FileDiff[];
}

export async function collectDiff(root: string, opts: { staged?: boolean; base?: string | null }): Promise<CollectedDiff> {
  if (opts.staged) {
    const out = await git(root, ["diff", "--cached", ...DIFF_FLAGS]);
    if (out === null) throw new GhostError("git-diff", "git diff --cached failed.");
    return { description: "staged changes", files: parseUnifiedDiff(out) };
  }
  const base = await resolveBase(root, opts.base ?? null);
  const mergeBase = (await git(root, ["merge-base", "HEAD", base]))?.trim();
  if (!mergeBase) throw new GhostError("no-merge-base", `No common ancestor between HEAD and ${base}.`, "Pass --base <branch> or use --staged.");
  const out = await git(root, ["diff", mergeBase, ...DIFF_FLAGS]);
  if (out === null) throw new GhostError("git-diff", `git diff ${mergeBase} failed.`);
  const files = parseUnifiedDiff(out);

  // Brand-new files Claude just wrote are usually untracked: include them too.
  const untracked = (await git(root, ["ls-files", "--others", "--exclude-standard"])) ?? "";
  for (const rel of untracked.split("\n").map((s) => s.trim()).filter(Boolean)) {
    try {
      const abs = join(root, rel);
      if (statSync(abs).size > 200_000) continue;
      const content = readFileSync(abs, "utf8");
      if (content.includes("\u0000")) continue;
      files.push(untrackedAsDiff(rel, content));
    } catch {
      // unreadable: skip
    }
  }
  return { description: `${base} (merge-base ${mergeBase.slice(0, 8)}) + uncommitted + untracked`, files };
}

/** git's empty tree: diffing against it shows every file of a commit as added. */
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/** The diff between two commits (e.g. what a push sends). `from` may be EMPTY_TREE. */
export async function collectRange(root: string, from: string, to: string): Promise<CollectedDiff> {
  const out = await git(root, ["diff", from, to, ...DIFF_FLAGS]);
  if (out === null) throw new GhostError("git-diff", `git diff ${from}..${to} failed.`, "Check that both commits exist locally (git fetch).");
  const label = from === EMPTY_TREE ? `all files at ${to.slice(0, 8)}` : `${from.slice(0, 8)}..${to.slice(0, 8)}`;
  return { description: label, files: parseUnifiedDiff(out) };
}

/** Content of `path` at commit `rev`, or null. */
export async function showFile(root: string, rev: string, path: string): Promise<string | null> {
  return git(root, ["show", `${rev}:${path}`]);
}

/** Merge-base of `rev` with the detected (or given) base branch, or null. */
export async function mergeBaseWith(root: string, rev: string, base: string | null): Promise<string | null> {
  try {
    const b = await resolveBase(root, base);
    return (await git(root, ["merge-base", rev, b]))?.trim() || null;
  } catch {
    return null;
  }
}

/** Downloads the diff of a GitHub pull request (open or merged) with `gh pr diff`. */
export async function collectPrDiff(root: string, pr: number): Promise<CollectedDiff> {
  const view = await run("gh", ["pr", "view", String(pr), "--json", "number,title,author,url,state,baseRefName"], { cwd: root });
  if (view.code !== 0) {
    if (/no pull requests? found|Could not resolve/i.test(view.stderr)) {
      throw new GhostError("pr-not-found", `Pull request #${pr} was not found in this repository.`, "Check the number with `gh pr list`.");
    }
    if (/auth|login/i.test(view.stderr)) throw new GhostError("gh-auth", "GitHub CLI is not logged in.", "Run `gh auth login`.");
    throw new GhostError("gh-failed", `gh pr view failed: ${view.stderr.trim()}`);
  }
  const meta = JSON.parse(view.stdout) as { number: number; title: string; author: { login: string } | null; url: string; state: string; baseRefName: string };
  const diff = await run("gh", ["pr", "diff", String(pr), "--color", "never"], { cwd: root });
  if (diff.code !== 0) throw new GhostError("gh-failed", `gh pr diff failed: ${diff.stderr.trim()}`, "Very large PRs can exceed GitHub's diff limit; review locally with --base instead.");
  return {
    description: `PR #${meta.number} "${meta.title}" by @${meta.author?.login ?? "unknown"} (${meta.state.toLowerCase()}, into ${meta.baseRefName}) ${meta.url}`,
    files: parseUnifiedDiff(diff.stdout),
  };
}

// ---------------------------------------------------------------------------
// Review context for Claude
// ---------------------------------------------------------------------------

export function rulesForFile(path: string, rules: readonly Rule[]): Rule[] {
  return rules.filter((r) => r.status === "active" && matchAny(path, r.globs)).sort((a, b) => b.weight - a.weight);
}

const MAX_LINES_PER_FILE = 300;
const MAX_LINES_TOTAL = 2500;

function renderHunks(f: FileDiff, budget: { left: number }): string {
  const out: string[] = [];
  let used = 0;
  for (const h of f.hunks) {
    out.push(h.header.replace(/^(@@[^@]*@@).*$/, "$1"));
    for (const l of h.lines) {
      if (used >= MAX_LINES_PER_FILE || budget.left <= 0) {
        out.push(`… (truncated; read the file for the rest)`);
        return out.join("\n");
      }
      const num = l.newLine !== undefined ? String(l.newLine).padStart(5) : "     ";
      out.push(`${num} ${l.type}${l.text}`);
      used++;
      budget.left--;
    }
  }
  return out.join("\n");
}

export interface ReviewContextOptions {
  description: string;
  persona?: string;
  comments?: readonly ReviewComment[];
}

export function buildReviewContext(files: readonly FileDiff[], rulesFile: RulesFile, opts: ReviewContextOptions): string {
  const reviewable = files.filter(
    (f) => !f.path.startsWith(".claude/ghost/") && f.status !== "deleted" && !f.binary && f.hunks.some((h) => h.lines.some((l) => l.type === "+")),
  );
  if (!reviewable.length) return "NO_CHANGES: nothing to review (no added or modified lines).";

  const perFile = reviewable.map((f) => ({ file: f, rules: rulesForFile(f.path, rulesFile.rules) }));
  const inScope = new Map<string, { rule: Rule; label: string }>();
  for (const { rules } of perFile) for (const r of rules) if (!inScope.has(r.id)) inScope.set(r.id, { rule: r, label: `R${inScope.size + 1}` });

  const out: string[] = [
    "# ghost review context",
    "",
    `Diff: ${opts.description} · ${reviewable.length} changed files · ${perFile.filter((p) => p.rules.length).length} with matching rules · ${inScope.size} rules in scope`,
    "",
  ];

  if (!inScope.size) {
    out.push("NO_MATCHING_RULES: none of the learned rules apply to these files.", "", "Changed files:", ...reviewable.map((f) => `- ${f.path}`));
    return out.join("\n");
  }

  out.push("## Rules in scope", "");
  for (const { rule, label } of inScope.values()) {
    out.push(`### ${label} \`${rule.id}\`: ${rule.title}`);
    const prCount = new Set(rule.evidence.map((e) => e.pr)).size;
    const files = [...new Set((rule.codeEvidence ?? []).map((c) => c.path))];
    const seen = [
      rule.occurrences ? `${rule.occurrences} review comments in ${prCount} PR${prCount === 1 ? "" : "s"} by ${reviewerList(rule)}` : "",
      files.length ? `followed in ${files.length} files of the code (e.g. ${files.slice(0, 2).join(", ")})` : "",
    ].filter(Boolean);
    out.push(`${seen.join(" · ")} · applies to ${rule.globs.join(", ")}`);
    const check = describeCheck(rule);
    if (check) out.push(`Automatic check: ${check.replace(/\*\*/g, "")}`);
    out.push(rule.description);
    if (rule.code?.bad) out.push(`Avoid:\n\`\`\`\n${rule.code.bad}\n\`\`\``);
    if (rule.code?.good) out.push(`Prefer:\n\`\`\`\n${rule.code.good}\n\`\`\``);
    for (const ex of rule.examples.slice(0, 2)) out.push(`> "${ex.quote}" (@${ex.reviewer}, PR #${ex.pr} ${ex.url})`);
    out.push("");
  }

  if (opts.persona) out.push(...personaSection(opts.persona, rulesFile, opts.comments ?? []), "");

  out.push("## Changes", "");
  const budget = { left: MAX_LINES_TOTAL };
  for (const { file, rules } of perFile) {
    if (!rules.length) continue;
    const labels = rules.map((r) => inScope.get(r.id)!.label).join(", ");
    out.push(`### ${file.path} (${file.status}; rules: ${labels})`, "```diff", renderHunks(file, budget), "```", "");
  }
  const clean = perFile.filter((p) => !p.rules.length).map((p) => p.file.path);
  if (clean.length) out.push("## Changed files with no applicable rules", "", ...clean.map((p) => `- ${p}`), "");
  return out.join("\n");
}

function personaSection(login: string, rulesFile: RulesFile, comments: readonly ReviewComment[]): string[] {
  const mine = comments
    .filter((c) => c.author.toLowerCase() === login.toLowerCase() && c.body.trim().length > 30)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 8);
  const theirRules = rulesFile.rules.filter((r) => r.status === "active" && r.reviewers.some((rv) => rv.login.toLowerCase() === login.toLowerCase()));
  if (!mine.length && !theirRules.length) {
    const known = new Map<string, number>();
    for (const r of rulesFile.rules) for (const rv of r.reviewers) known.set(rv.login, (known.get(rv.login) ?? 0) + rv.count);
    const top = [...known.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([l]) => l);
    throw new GhostError("unknown-reviewer", `No review history for @${login}.`, `Known reviewers: ${top.join(", ") || "(none)"}`);
  }
  const out = [`## Reviewer voice: @${login}`, "", `Rules @${login} enforces most: ${theirRules.slice(0, 5).map((r) => r.id).join(", ") || "(none)"}`, "", "Recent comments (for tone only):"];
  for (const c of mine) out.push(`> ${c.body.replace(/\s+/g, " ").slice(0, 280)}`);
  return out;
}
