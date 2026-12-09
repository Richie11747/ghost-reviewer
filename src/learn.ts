import { existsSync, readdirSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "./config.ts";
import { GhostError } from "./errors.ts";
import { cleanBody, filterComments } from "./filter.ts";
import { detectRepo, ensureGh, fetchMergedPrComments, gitRoot, log } from "./github.ts";
import {
  appendJsonl,
  loadComments,
  loadRules,
  loadState,
  paths,
  readJsonl,
  writeJson,
  writeJsonl,
  writeText,
  type Paths,
} from "./store.ts";
import type { ReviewComment } from "./types.ts";

export interface FetchArgs {
  cwd: string;
  prs?: number;
  full?: boolean;
  repo?: string;
}

export interface FetchSummary {
  /** Where Claude should write cluster files (outside the repo's protected .claude/ dir). */
  clustersDir: string;
  repo: string;
  prsFetched: number;
  prsScannedTotal: number;
  commentsSeen: number;
  commentsKept: number;
  dropped: Record<string, number>;
  pending: number;
  batches: string[];
  existingRules: number;
  truncated: boolean;
  mode: "full" | "incremental";
}

export async function runFetch(args: FetchArgs): Promise<FetchSummary> {
  await ensureGh();
  const root = await gitRoot(args.cwd);
  const repo = await detectRepo(root, args.repo);
  const p = paths(root);
  const cfg = loadConfig(p);
  const existingRules = loadRules(p);
  // Raw comments stay local: rules.json/rules.md are meant to be committed, the cache is not.
  if (!existsSync(join(p.dir, ".gitignore"))) writeText(join(p.dir, ".gitignore"), "cache/\n");

  let state = loadState(p, repo.nameWithOwner);
  if (args.full || (state.repo && state.repo !== repo.nameWithOwner)) {
    if (state.repo !== repo.nameWithOwner) log(`cache belongs to ${state.repo}; starting fresh for ${repo.nameWithOwner}.`);
    state = { repo: repo.nameWithOwner, lastMergedAt: null, processedPrs: [], dropped: {}, fetchedAt: null };
  }
  const full = state.processedPrs.length === 0;

  const max = args.prs ?? cfg.maxPrs;
  log(`${full ? "scanning" : "checking for new"} merged PRs in ${repo.nameWithOwner} (max ${max})...`);
  const result = await fetchMergedPrComments({
    repo: repo.nameWithOwner,
    max,
    skip: new Set(state.processedPrs),
    // Incremental: a PR last updated before our newest merge cannot have been merged after it.
    since: full ? null : state.lastMergedAt,
  });

  if (full && result.prs.length === 0) {
    throw new GhostError(
      "no-prs",
      `No merged pull requests found in ${repo.nameWithOwner}.`,
      "ghost-reviewer needs PR review history. Come back once your team has merged a few reviewed PRs.",
    );
  }

  const all = result.prs.flatMap((pr) => pr.comments);
  const { kept, dropped } = filterComments(all, cfg);

  // Append to the long-lived comment store, de-duplicated by id.
  const known = new Set(loadComments(p).map((c) => c.id));
  const fresh = kept.filter((c) => !known.has(c.id));
  appendJsonl(p.comments, fresh);

  // Pending = comments Claude has not clustered yet (survives interrupted runs).
  const pendingMap = new Map(readJsonl<ReviewComment>(p.pending).map((c) => [c.id, c]));
  for (const c of fresh) pendingMap.set(c.id, c);
  const pending = [...pendingMap.values()];
  writeJsonl(p.pending, pending);

  for (const pr of result.prs) {
    state.processedPrs.push(pr.number);
    if (!state.lastMergedAt || pr.mergedAt > state.lastMergedAt) state.lastMergedAt = pr.mergedAt;
  }
  for (const [k, v] of Object.entries(dropped)) state.dropped[k] = (state.dropped[k] ?? 0) + v;
  state.fetchedAt = new Date().toISOString();
  writeJson(p.state, state);

  const batches = writeBatches(p, pending, cfg.batchSize);

  // Claude writes its cluster JSON here. It must live outside .claude/: Claude Code's Write tool
  // treats .claude/ as a protected path.
  const clustersDir = join(tmpdir(), "ghost-reviewer", repo.nameWithOwner.replace(/[^A-Za-z0-9_.-]/g, "_"), "clusters");
  rmSync(clustersDir, { recursive: true, force: true });
  mkdirSync(clustersDir, { recursive: true });

  return {
    clustersDir,
    repo: repo.nameWithOwner,
    prsFetched: result.prs.length,
    prsScannedTotal: state.processedPrs.length,
    commentsSeen: all.length,
    commentsKept: fresh.length,
    dropped,
    pending: pending.length,
    batches,
    existingRules: existingRules?.rules.length ?? 0,
    truncated: result.truncated,
    mode: full ? "full" : "incremental",
  };
}

// ---------------------------------------------------------------------------
// Batches: compact, token-friendly text files Claude reads to cluster comments
// ---------------------------------------------------------------------------

const MAX_BODY = 500;
const HUNK_LINES = 6;

export function formatComment(c: ReviewComment): string {
  const where = c.path ? ` ${c.path}` : " (PR-level review)";
  const reply = c.replyTo ? ` reply-to:${c.replyTo}` : "";
  let body = cleanBody(c.body).replace(/\n+/g, " ⏎ ");
  if (body.length > MAX_BODY) body = body.slice(0, MAX_BODY) + "…";
  const lines = [`[${c.id}] PR#${c.pr} @${c.author}${where}${reply}`, `  ${body}`];
  if (c.diffHunk) {
    const hunk = c.diffHunk
      .split("\n")
      .filter((l) => !l.startsWith("@@"))
      .slice(-HUNK_LINES)
      .map((l) => `  | ${l.length > 160 ? l.slice(0, 160) + "…" : l}`);
    lines.push(...hunk);
  }
  return lines.join("\n");
}

/** Groups by top-level directory so related comments land in the same batch. */
export function buildBatches(comments: readonly ReviewComment[], size: number): ReviewComment[][] {
  const dirOf = (c: ReviewComment) => (c.path ?? "~").split("/").slice(0, 2).join("/");
  const sorted = [...comments].sort((a, b) => {
    const da = dirOf(a);
    const db = dirOf(b);
    return da === db ? a.pr - b.pr || a.id.localeCompare(b.id) : da.localeCompare(db);
  });
  const out: ReviewComment[][] = [];
  for (let i = 0; i < sorted.length; i += size) out.push(sorted.slice(i, i + size));
  return out;
}

function writeBatches(p: Paths, pending: readonly ReviewComment[], size: number): string[] {
  rmSync(p.batches, { recursive: true, force: true });
  mkdirSync(p.batches, { recursive: true });
  const batches = buildBatches(pending, Math.max(10, size));
  const files: string[] = [];
  batches.forEach((batch, i) => {
    const file = join(p.batches, `${String(i + 1).padStart(3, "0")}.md`);
    const header =
      `# ghost-reviewer batch ${i + 1}/${batches.length} (${batch.length} comments)\n` +
      `# Format: [comment-id] PR#number @reviewer path, then the comment, then "|" lines of the code it was left on.\n\n`;
    writeText(file, header + batch.map(formatComment).join("\n\n") + "\n");
    files.push(file);
  });
  return files;
}

export function listBatches(p: Paths): string[] {
  try {
    return readdirSync(p.batches)
      .filter((f) => f.endsWith(".md"))
      .sort()
      .map((f) => join(p.batches, f));
  } catch {
    return [];
  }
}
