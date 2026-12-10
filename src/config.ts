import { readJson, type Paths } from "./store.ts";

export interface GhostConfig {
  /** How many recently merged PRs to scan on a full run. */
  maxPrs: number;
  /** Extra logins to ignore (on top of bots and PR authors). */
  ignoreAuthors: string[];
  /** A theme needs this many comments before it becomes an active rule. */
  minOccurrences: number;
  /** Max rules the edit hook injects per file. */
  hookMaxRules: number;
  /** Base branch for /ghost:review. Auto-detected when null. */
  baseBranch: string | null;
  /** Only learn from comments on files matching these globs (empty = all). */
  include: string[];
  /** Ignore comments on files matching these globs. */
  exclude: string[];
  /** Comments per batch handed to Claude for clustering. */
  batchSize: number;
  /** A convention seen in this many distinct files (by `ghost scan`) becomes an active rule. */
  minCodeFiles: number;
  /** Max source files `ghost scan` hands to Claude (a stratified sample when the repo is bigger). */
  scanMaxFiles: number;
  /** Lines shown per file in scan batches. */
  scanLinesPerFile: number;
  /** Approximate lines of code per scan batch. */
  scanBatchLines: number;
  /** `ghost check` exits non-zero on: "error" (default), "warning", or "never". */
  failOn: "error" | "warning" | "never";
  /** Share of measured files that must already conform before a check is enforced as an error. */
  enforceThreshold: number;
}

export const DEFAULT_CONFIG: GhostConfig = {
  maxPrs: 200,
  ignoreAuthors: [],
  minOccurrences: 2,
  hookMaxRules: 5,
  baseBranch: null,
  include: [],
  exclude: ["**/package-lock.json", "**/yarn.lock", "**/pnpm-lock.yaml", "**/*.min.js", "**/dist/**", "**/vendor/**"],
  batchSize: 120,
  minCodeFiles: 3,
  scanMaxFiles: 300,
  scanLinesPerFile: 150,
  scanBatchLines: 3500,
  failOn: "error",
  enforceThreshold: 0.95,
};

export function loadConfig(p: Paths): GhostConfig {
  const user = readJson<Partial<GhostConfig>>(p.config, {});
  return { ...DEFAULT_CONFIG, ...user };
}
