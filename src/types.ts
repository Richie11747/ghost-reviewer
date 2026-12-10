/** Shared data types for ghost-reviewer. */

export type CommentKind = "inline" | "review";

/** A single human review comment, normalized from the GitHub GraphQL API. */
export interface ReviewComment {
  /** Stable id: `c_<databaseId>` for inline comments, `r_<databaseId>` for review bodies. */
  id: string;
  kind: CommentKind;
  pr: number;
  prTitle: string;
  prAuthor: string;
  author: string;
  /** GraphQL `__typename` of the author (`User`, `Bot`, `Mannequin`, ...). */
  authorType: string;
  body: string;
  url: string;
  createdAt: string;
  /** File path for inline comments. */
  path?: string;
  /** The diff hunk the inline comment was attached to (code context). */
  diffHunk?: string;
  /** Set when this inline comment is a reply inside a thread. */
  replyTo?: string;
}

/** A place in the codebase that follows a convention (evidence for rules learned from code). */
export interface CodeRef {
  path: string;
  line: number;
  /** The line itself, trimmed, captured at merge time. */
  snippet?: string;
}

/**
 * A machine-checkable form of a rule, evaluated without a model by `ghost check`, the git pre-push hook,
 * CI and the post-edit hook. Only changed code is checked: added lines (forbid) and added files (require).
 */
export interface RuleCheck {
  /** JS regex. A violation when an added line matches. */
  forbid?: string;
  /** JS regex (multiline). A violation when an added file's content does not match. */
  require?: string;
  ignoreCase?: boolean;
  /** For `require`: also check modified files, not only added ones (default false). */
  allFiles?: boolean;
  /** Shown on violations. Defaults to the rule title. */
  message?: string;
  /** error: blocks push/CI. warning: reported only. Derived from `measured` unless `pinned`. */
  severity: "error" | "warning";
  /** Set by `ghost enforce` / `ghost advise`: re-measuring no longer changes the severity. */
  pinned?: boolean;
  /** How existing code fares against the check: the evidence that it is safe to enforce. */
  measured?: { files: number; conforming: number; at: string };
}

export interface CodeExample {
  bad?: string;
  good?: string;
}

export interface ReviewerCount {
  login: string;
  count: number;
}

export interface RuleExample {
  pr: number;
  url: string;
  reviewer: string;
  quote: string;
}

export type RuleStatus = "active" | "candidate" | "muted";

export interface Rule {
  id: string;
  title: string;
  description: string;
  globs: string[];
  weight: number;
  occurrences: number;
  reviewers: ReviewerCount[];
  firstSeen: string;
  lastSeen: string;
  examples: RuleExample[];
  code?: CodeExample;
  /**
   * The comments that back this rule. The source of truth for every derived number.
   * Stored compactly so rules.json is self-contained (the comment cache is not committed).
   */
  evidence: EvidenceRef[];
  /** Places in the code that follow this rule (from `ghost scan`). Absent for rules learned only from reviews. */
  codeEvidence?: CodeRef[];
  /** Deterministic check, when the rule can be expressed as a pattern. */
  check?: RuleCheck;
  status: RuleStatus;
}

export interface EvidenceRef {
  id: string;
  pr: number;
  reviewer: string;
  /** YYYY-MM-DD */
  date: string;
  path?: string;
}

export interface RulesFile {
  version: 1;
  repo: string;
  generatedAt: string;
  source: {
    prsScanned: number;
    commentsKept: number;
    lastMergedAt: string | null;
    /** Source files read by the last `ghost scan`, when rules were also learned from code. */
    filesScanned?: number;
  };
  rules: Rule[];
}

/** Clustering output that Claude writes during `/ghost:learn`. */
export interface ClusterOp {
  op: "create" | "update";
  id: string;
  title?: string;
  description?: string;
  globs?: string[];
  /** Review comments that express the rule (from `ghost fetch` batches). */
  commentIds?: string[];
  /** `path:line` places in the code that follow the rule (from `ghost scan` batches). */
  codeRefs?: string[];
  code?: CodeExample;
  /** Proposed deterministic check; merge validates it and measures it against the scanned code. */
  check?: { forbid?: string; require?: string; ignoreCase?: boolean; allFiles?: boolean; message?: string };
}

export interface ClusterFile {
  ops: ClusterOp[];
}

export interface FetchState {
  repo: string;
  lastMergedAt: string | null;
  processedPrs: number[];
  dropped: Record<string, number>;
  fetchedAt: string | null;
}

/** What the last `ghost scan` read, so merge can verify the `path:line` refs Claude cites. */
export interface ScanState {
  scannedAt: string;
  files: Array<{ id: string; path: string; lines: number }>;
}
