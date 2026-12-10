import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { GhostError } from "./errors.ts";
import type { FetchState, ReviewComment, RulesFile } from "./types.ts";

/** All files ghost-reviewer keeps inside a repository. */
export function paths(root: string) {
  const dir = join(root, ".claude", "ghost");
  const cache = join(dir, "cache");
  return {
    dir,
    config: join(dir, "config.json"),
    rulesJson: join(dir, "rules.json"),
    rulesMd: join(dir, "rules.md"),
    statsMd: join(dir, "stats.md"),
    cache,
    comments: join(cache, "comments.jsonl"),
    pending: join(cache, "pending.jsonl"),
    state: join(cache, "state.json"),
    batches: join(cache, "batches"),
    codeFiles: join(cache, "code-files.json"),
    codeBatches: join(cache, "code-batches"),
  };
}

export type Paths = ReturnType<typeof paths>;

export function readJson<T>(file: string, fallback: T): T {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch (e) {
    throw new GhostError("bad-json", `Could not parse ${file}: ${(e as Error).message}`, "Fix or delete the file and retry.");
  }
}

export function writeJson(file: string, data: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf8");
}

export function writeText(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, "utf8");
}

export function readJsonl<T>(file: string): T[] {
  if (!existsSync(file)) return [];
  const out: T[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch {
      // A torn last line (e.g. interrupted run) is skipped rather than fatal.
    }
  }
  return out;
}

export function writeJsonl(file: string, rows: unknown[]): void {
  writeText(file, rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : ""));
}

export function appendJsonl(file: string, rows: unknown[]): void {
  if (!rows.length) return;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
}

export function emptyRules(repo: string): RulesFile {
  return {
    version: 1,
    repo,
    generatedAt: new Date(0).toISOString(),
    source: { prsScanned: 0, commentsKept: 0, lastMergedAt: null },
    rules: [],
  };
}

export function loadRules(p: Paths): RulesFile | null {
  const data = readJson<RulesFile | null>(p.rulesJson, null);
  if (data && data.version !== 1) {
    throw new GhostError("rules-version", `Unsupported rules.json version ${String(data.version)}.`, "Update the ghost plugin.");
  }
  return data;
}

export function requireRules(p: Paths): RulesFile {
  const rules = loadRules(p);
  if (!rules || rules.rules.length === 0) {
    throw new GhostError("no-rules", "No rules found in .claude/ghost/rules.json.", "Run /ghost:learn first.");
  }
  return rules;
}

export function loadState(p: Paths, repo: string): FetchState {
  return readJson<FetchState>(p.state, {
    repo,
    lastMergedAt: null,
    processedPrs: [],
    dropped: {},
    fetchedAt: null,
  });
}

export function loadComments(p: Paths): ReviewComment[] {
  return readJsonl<ReviewComment>(p.comments);
}
