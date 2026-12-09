import { GhostError } from "./errors.ts";
import { run, sleep } from "./exec.ts";
import type { ReviewComment } from "./types.ts";

/** Logs progress to stderr so stdout stays machine-readable. */
export const log = (msg: string) => process.stderr.write(`ghost: ${msg}\n`);

export async function ensureGh(): Promise<void> {
  await run("gh", ["--version"]); // throws a friendly GhostError if missing
  const auth = await run("gh", ["auth", "status"]);
  if (auth.code !== 0) {
    throw new GhostError(
      "gh-auth",
      "GitHub CLI is not logged in.",
      "Run `gh auth login` (the token needs `repo` read access for private repos).",
    );
  }
}

export async function gitRoot(cwd: string): Promise<string> {
  const res = await run("git", ["rev-parse", "--show-toplevel"], { cwd });
  if (res.code !== 0) {
    throw new GhostError("not-git", "This directory is not inside a git repository.", "cd into your project and retry.");
  }
  return res.stdout.trim();
}

export interface RepoInfo {
  nameWithOwner: string;
  defaultBranch: string | null;
}

export async function detectRepo(cwd: string, override?: string): Promise<RepoInfo> {
  const args = ["repo", "view", "--json", "nameWithOwner,defaultBranchRef"];
  if (override) args.splice(2, 0, override);
  const res = await run("gh", args, { cwd });
  if (res.code !== 0) {
    const err = res.stderr;
    if (/no git remotes|none of the git remotes|not a git repository|could not determine/i.test(err)) {
      throw new GhostError(
        "not-github",
        "This repository has no GitHub remote.",
        "ghost-reviewer learns from GitHub pull requests. Add a GitHub remote, or pass --repo owner/name.",
      );
    }
    if (/Could not resolve to a Repository|HTTP 404/i.test(err)) {
      throw new GhostError("repo-not-found", `GitHub repository ${override ?? ""} not found or not accessible.`, "Check the name and your gh permissions.");
    }
    throw new GhostError("gh-failed", `gh repo view failed: ${err.trim()}`);
  }
  const data = JSON.parse(res.stdout) as { nameWithOwner: string; defaultBranchRef: { name: string } | null };
  return { nameWithOwner: data.nameWithOwner, defaultBranch: data.defaultBranchRef?.name ?? null };
}

// ---------------------------------------------------------------------------
// GraphQL with retries, backoff and rate-limit awareness
// ---------------------------------------------------------------------------

class RetryableError extends Error {
  readonly rateLimited: boolean;
  constructor(message: string, rateLimited: boolean) {
    super(message);
    this.rateLimited = rateLimited;
  }
}

async function graphqlOnce<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const res = await run("gh", ["api", "graphql", "--input", "-"], {
    input: JSON.stringify({ query, variables }),
  });
  if (res.code === 0) return JSON.parse(res.stdout) as T;
  const err = `${res.stderr}\n${res.stdout}`;
  if (/secondary rate limit|abuse|API rate limit|rate limit exceeded|HTTP 429/i.test(err)) {
    throw new RetryableError(err.trim(), true);
  }
  if (/HTTP 5\d\d|timeout|timed out|ECONNRESET|EOF|something went wrong|Bad Gateway|couldn't respond/i.test(err)) {
    throw new RetryableError(err.trim(), false);
  }
  if (/HTTP 401|Bad credentials|gh auth login/i.test(err)) {
    throw new GhostError("gh-auth", "GitHub rejected the credentials.", "Run `gh auth login` again.");
  }
  if (/Could not resolve to a Repository/i.test(err)) {
    throw new GhostError("repo-not-found", "GitHub repository not found or not accessible.", "Check gh permissions for this repo.");
  }
  if (/HTTP 403/i.test(err)) {
    throw new GhostError("forbidden", "GitHub denied access (HTTP 403).", "Your token may lack access to this repo (SSO authorization?).");
  }
  throw new GhostError("graphql", `GitHub API error: ${err.trim().slice(0, 500)}`);
}

async function secondsUntilGraphqlReset(): Promise<number | null> {
  const res = await run("gh", ["api", "rate_limit"]);
  if (res.code !== 0) return null;
  try {
    const data = JSON.parse(res.stdout) as { resources: { graphql: { remaining: number; reset: number } } };
    if (data.resources.graphql.remaining > 0) return null;
    return Math.max(0, data.resources.graphql.reset - Math.floor(Date.now() / 1000));
  } catch {
    return null;
  }
}

const MAX_WAIT_S = 20 * 60;

// ---------------------------------------------------------------------------
// Fetching merged PRs and their review comments
// ---------------------------------------------------------------------------

const PR_QUERY = `
query($owner: String!, $name: String!, $first: Int!, $after: String) {
  rateLimit { cost remaining resetAt }
  repository(owner: $owner, name: $name) {
    pullRequests(states: MERGED, first: $first, after: $after, orderBy: {field: UPDATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title url mergedAt updatedAt
        author { login __typename }
        reviews(first: 50) {
          pageInfo { hasNextPage }
          nodes { databaseId body state submittedAt url author { login __typename } }
        }
        reviewThreads(first: 60) {
          pageInfo { hasNextPage }
          nodes {
            comments(first: 20) {
              pageInfo { hasNextPage }
              nodes {
                databaseId body createdAt url path diffHunk
                author { login __typename }
                replyTo { databaseId }
              }
            }
          }
        }
      }
    }
  }
}`;

interface Actor {
  login: string;
  __typename: string;
}

interface PageFlag {
  hasNextPage: boolean;
  endCursor?: string | null;
}

export interface PrNode {
  number: number;
  title: string;
  url: string;
  mergedAt: string;
  updatedAt: string;
  author: Actor | null;
  reviews: { pageInfo?: PageFlag; nodes: Array<{ databaseId: number; body: string; state: string; submittedAt: string | null; url: string; author: Actor | null }> };
  reviewThreads: {
    pageInfo?: PageFlag;
    nodes: Array<{
      comments: {
        pageInfo?: PageFlag;
        nodes: Array<{
          databaseId: number;
          body: string;
          createdAt: string;
          url: string;
          path: string | null;
          diffHunk: string | null;
          author: Actor | null;
          replyTo: { databaseId: number } | null;
        }>;
      };
    }>;
  };
}

interface PrPage {
  data: {
    rateLimit: { cost: number; remaining: number; resetAt: string };
    repository: {
      pullRequests: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: PrNode[] };
    } | null;
  };
}

export interface FetchedPr {
  number: number;
  mergedAt: string;
  comments: ReviewComment[];
}

export interface FetchOptions {
  repo: string;
  /** Max number of *new* merged PRs to collect. */
  max: number;
  /** PR numbers already processed in an earlier run (skipped). */
  skip: ReadonlySet<number>;
  /** Stop once PRs were last updated before this ISO date (incremental runs). */
  since: string | null;
}

export interface FetchResult {
  prs: FetchedPr[];
  /** True when we stopped early (rate limit wait too long). Progress is still usable. */
  truncated: boolean;
  scanned: number;
}

export function toComments(pr: PrNode): ReviewComment[] {
  const prAuthor = pr.author?.login ?? "";
  const out: ReviewComment[] = [];
  for (const r of pr.reviews.nodes) {
    if (!r.body?.trim()) continue;
    out.push({
      id: `r_${r.databaseId}`,
      kind: "review",
      pr: pr.number,
      prTitle: pr.title,
      prAuthor,
      author: r.author?.login ?? "",
      authorType: r.author?.__typename ?? "User",
      body: r.body,
      url: r.url,
      createdAt: r.submittedAt ?? pr.mergedAt,
    });
  }
  for (const t of pr.reviewThreads.nodes) {
    for (const c of t.comments.nodes) {
      const comment: ReviewComment = {
        id: `c_${c.databaseId}`,
        kind: "inline",
        pr: pr.number,
        prTitle: pr.title,
        prAuthor,
        author: c.author?.login ?? "",
        authorType: c.author?.__typename ?? "User",
        body: c.body,
        url: c.url,
        createdAt: c.createdAt,
      };
      if (c.path) comment.path = c.path;
      if (c.diffHunk) comment.diffHunk = c.diffHunk;
      if (c.replyTo) comment.replyTo = `c_${c.replyTo.databaseId}`;
      out.push(comment);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Completing big PRs: the page query caps reviews/threads/comments to stay fast;
// PRs that hit a cap are re-fetched fully, page by page.
// ---------------------------------------------------------------------------

export function isTruncated(pr: PrNode): boolean {
  return Boolean(
    pr.reviews.pageInfo?.hasNextPage || pr.reviewThreads.pageInfo?.hasNextPage || pr.reviewThreads.nodes.some((t) => t.comments.pageInfo?.hasNextPage),
  );
}

const FULL_REVIEWS_QUERY = `
query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviews(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { databaseId body state submittedAt url author { login __typename } }
      }
    }
  }
}`;

const FULL_THREADS_QUERY = `
query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 50, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          comments(first: 100) {
            nodes {
              databaseId body createdAt url path diffHunk
              author { login __typename }
              replyTo { databaseId }
            }
          }
        }
      }
    }
  }
}`;

interface FullReviewsPage {
  data: { repository: { pullRequest: { reviews: PrNode["reviews"] & { pageInfo: PageFlag } } } };
}
interface FullThreadsPage {
  data: { repository: { pullRequest: { reviewThreads: PrNode["reviewThreads"] & { pageInfo: PageFlag } } } };
}

async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (!(e instanceof RetryableError) || attempt > 5) throw e;
      const wait = e.rateLimited ? ((await secondsUntilGraphqlReset()) ?? 60 * attempt) : 2 ** attempt;
      if (wait > MAX_WAIT_S) throw new GhostError("rate-limit", "GitHub rate limit exhausted.", "Retry in an hour; progress is kept.");
      log(`retrying in ${wait}s...`);
      await sleep(wait * 1000);
    }
  }
}

export async function completePr(repo: string, pr: PrNode): Promise<PrNode> {
  const [owner, name] = repo.split("/");
  const reviews: PrNode["reviews"]["nodes"] = [];
  let after: string | null = null;
  do {
    const page: FullReviewsPage = await withRetry(() => graphqlOnce<FullReviewsPage>(FULL_REVIEWS_QUERY, { owner, name, number: pr.number, after }));
    const conn: FullReviewsPage["data"]["repository"]["pullRequest"]["reviews"] = page.data.repository.pullRequest.reviews;
    reviews.push(...conn.nodes);
    after = conn.pageInfo.hasNextPage ? (conn.pageInfo.endCursor ?? null) : null;
  } while (after);

  const threads: PrNode["reviewThreads"]["nodes"] = [];
  after = null;
  do {
    const page: FullThreadsPage = await withRetry(() => graphqlOnce<FullThreadsPage>(FULL_THREADS_QUERY, { owner, name, number: pr.number, after }));
    const conn: FullThreadsPage["data"]["repository"]["pullRequest"]["reviewThreads"] = page.data.repository.pullRequest.reviewThreads;
    threads.push(...conn.nodes);
    after = conn.pageInfo.hasNextPage ? (conn.pageInfo.endCursor ?? null) : null;
  } while (after);

  return { ...pr, reviews: { nodes: reviews }, reviewThreads: { nodes: threads } };
}

export async function fetchMergedPrComments(opts: FetchOptions): Promise<FetchResult> {
  const [owner, name] = opts.repo.split("/");
  const prs: FetchedPr[] = [];
  let after: string | null = null;
  let pageSize = 10;
  let attempt = 0;
  let scanned = 0;

  while (prs.length < opts.max) {
    let page: PrPage;
    try {
      page = await graphqlOnce<PrPage>(PR_QUERY, { owner, name, first: pageSize, after });
      attempt = 0;
    } catch (e) {
      if (!(e instanceof RetryableError)) throw e;
      attempt++;
      if (attempt > 6) {
        throw new GhostError("github-unavailable", `GitHub API kept failing: ${e.message.slice(0, 300)}`, "Retry later.");
      }
      if (e.rateLimited) {
        const reset = await secondsUntilGraphqlReset();
        const wait = reset ?? Math.min(60 * 2 ** (attempt - 1), MAX_WAIT_S);
        if (wait > MAX_WAIT_S) {
          log(`rate limit resets in ${Math.ceil(wait / 60)} min; stopping early with ${prs.length} PRs.`);
          return { prs, truncated: true, scanned };
        }
        log(`rate limited, waiting ${wait}s (attempt ${attempt})...`);
        await sleep(wait * 1000);
      } else {
        // Large PRs can make GitHub time out: retry with a smaller page.
        pageSize = Math.max(1, Math.floor(pageSize / 2));
        const wait = 2 ** attempt;
        log(`GitHub hiccup, retrying in ${wait}s with page size ${pageSize}...`);
        await sleep(wait * 1000);
      }
      continue;
    }

    const repo = page.data.repository;
    if (!repo) throw new GhostError("repo-not-found", `Repository ${opts.repo} not found.`);
    const conn = repo.pullRequests;
    let reachedSince = false;
    for (const node of conn.nodes) {
      scanned++;
      if (opts.since && node.updatedAt < opts.since) {
        reachedSince = true;
        break;
      }
      if (opts.skip.has(node.number)) continue;
      let full = node;
      if (isTruncated(node)) {
        log(`PR #${node.number} has a long review history, fetching all of it...`);
        full = await completePr(opts.repo, node);
      }
      prs.push({ number: node.number, mergedAt: node.mergedAt, comments: toComments(full) });
      if (prs.length >= opts.max) break;
    }
    log(`fetched ${prs.length}/${opts.max} PRs (rate limit remaining: ${page.data.rateLimit.remaining})`);

    if (reachedSince || !conn.pageInfo.hasNextPage) break;
    after = conn.pageInfo.endCursor;
    if (pageSize < 10) pageSize = Math.min(10, pageSize * 2);

    const rl = page.data.rateLimit;
    if (rl.remaining < Math.max(20, rl.cost * 3)) {
      const wait = Math.max(0, Math.ceil((Date.parse(rl.resetAt) - Date.now()) / 1000)) + 5;
      if (wait > MAX_WAIT_S) {
        log(`rate limit nearly exhausted; resets in ${Math.ceil(wait / 60)} min. Stopping early.`);
        return { prs, truncated: true, scanned };
      }
      log(`rate limit low, pausing ${wait}s until reset...`);
      await sleep(wait * 1000);
    }
  }
  return { prs, truncated: false, scanned };
}
