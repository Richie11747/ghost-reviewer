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
  commentIds: string[];
  code?: CodeExample;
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
