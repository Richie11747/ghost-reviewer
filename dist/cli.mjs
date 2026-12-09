#!/usr/bin/env node

// src/errors.ts
var GhostError = class extends Error {
  hint;
  code;
  constructor(code, message, hint) {
    super(message);
    this.name = "GhostError";
    this.code = code;
    this.hint = hint;
  }
};
function formatError(err) {
  if (err instanceof GhostError) {
    return `ghost: ${err.message}${err.hint ? `
  hint: ${err.hint}` : ""}`;
  }
  const msg = err instanceof Error ? err.stack ?? err.message : String(err);
  return `ghost: unexpected error: ${msg}
  Please report this at https://github.com/OWNER/ghost-reviewer/issues`;
}

// src/learn.ts
import { readdirSync, rmSync, mkdirSync as mkdirSync2 } from "node:fs";
import { join as join2 } from "node:path";

// src/store.ts
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
function paths(root) {
  const dir = join(root, ".claude", "ghost");
  const cache2 = join(dir, "cache");
  return {
    dir,
    config: join(dir, "config.json"),
    rulesJson: join(dir, "rules.json"),
    rulesMd: join(dir, "rules.md"),
    statsMd: join(dir, "stats.md"),
    cache: cache2,
    comments: join(cache2, "comments.jsonl"),
    pending: join(cache2, "pending.jsonl"),
    state: join(cache2, "state.json"),
    batches: join(cache2, "batches"),
    clusters: join(cache2, "clusters")
  };
}
function readJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new GhostError("bad-json", `Could not parse ${file}: ${e.message}`, "Fix or delete the file and retry.");
  }
}
function writeJson(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf8");
}
function writeText(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, "utf8");
}
function readJsonl(file) {
  if (!existsSync(file)) return [];
  const out = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
    }
  }
  return out;
}
function writeJsonl(file, rows) {
  writeText(file, rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : ""));
}
function appendJsonl(file, rows) {
  if (!rows.length) return;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
}
function loadRules(p) {
  const data = readJson(p.rulesJson, null);
  if (data && data.version !== 1) {
    throw new GhostError("rules-version", `Unsupported rules.json version ${String(data.version)}.`, "Update the ghost plugin.");
  }
  return data;
}
function loadState(p, repo) {
  return readJson(p.state, {
    repo,
    lastMergedAt: null,
    processedPrs: [],
    dropped: {},
    fetchedAt: null
  });
}
function loadComments(p) {
  return readJsonl(p.comments);
}

// src/config.ts
var DEFAULT_CONFIG = {
  maxPrs: 200,
  ignoreAuthors: [],
  minOccurrences: 2,
  hookMaxRules: 5,
  baseBranch: null,
  include: [],
  exclude: ["**/package-lock.json", "**/yarn.lock", "**/pnpm-lock.yaml", "**/*.min.js", "**/dist/**", "**/vendor/**"],
  batchSize: 120
};
function loadConfig(p) {
  const user = readJson(p.config, {});
  return { ...DEFAULT_CONFIG, ...user };
}

// src/glob.ts
var cache = /* @__PURE__ */ new Map();
function normalizePath(p) {
  let out = p.replace(/\\/g, "/");
  while (out.startsWith("./")) out = out.slice(2);
  return out.replace(/^\/+/, "");
}
function globToRegExp(glob) {
  const cached = cache.get(glob);
  if (cached) return cached;
  let g = normalizePath(glob.trim());
  if (g === "" || g === "**") g = "**";
  else if (!g.includes("/")) g = `**/${g}`;
  else if (g.endsWith("/")) g = `${g}**`;
  const re = new RegExp(`^${translate(g)}$`);
  cache.set(glob, re);
  return re;
}
function translate(g) {
  let out = "";
  let i = 0;
  while (i < g.length) {
    const c = g[i];
    if (c === "*") {
      if (g[i + 1] === "*") {
        const prevSlash = i === 0 || g[i - 1] === "/";
        const nextSlash = g[i + 2] === "/";
        if (prevSlash && nextSlash) {
          out += "(?:.*/)?";
          i += 3;
          continue;
        }
        out += ".*";
        i += 2;
        continue;
      }
      out += "[^/]*";
      i++;
      continue;
    }
    if (c === "?") {
      out += "[^/]";
      i++;
      continue;
    }
    if (c === "[") {
      const close = g.indexOf("]", i + 1);
      if (close > i + 1) {
        let body = g.slice(i + 1, close);
        if (body.startsWith("!")) body = "^" + body.slice(1);
        out += `[${body.replace(/\\/g, "\\\\")}]`;
        i = close + 1;
        continue;
      }
    }
    if (c === "{") {
      const close = matchingBrace(g, i);
      if (close > 0) {
        const parts = splitTopLevel(g.slice(i + 1, close));
        out += `(?:${parts.map(translate).join("|")})`;
        i = close + 1;
        continue;
      }
    }
    out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    i++;
  }
  return out;
}
function matchingBrace(s, open) {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === "{") depth++;
    else if (s[i] === "}" && --depth === 0) return i;
  }
  return -1;
}
function splitTopLevel(s) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "{") depth++;
    else if (s[i] === "}") depth--;
    else if (s[i] === "," && depth === 0) {
      parts.push(s.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(s.slice(start));
  return parts;
}
function matchAny(path, globs) {
  const p = normalizePath(path);
  return globs.some((g) => globToRegExp(g).test(p));
}

// src/filter.ts
var KNOWN_BOTS = /* @__PURE__ */ new Set([
  "dependabot",
  "renovate",
  "github-actions",
  "codecov",
  "codecov-commenter",
  "coveralls",
  "sonarcloud",
  "sonarqubecloud",
  "netlify",
  "vercel",
  "copilot",
  "copilot-pull-request-reviewer",
  "coderabbitai",
  "sourcery-ai",
  "deepsource-autofix",
  "gemini-code-assist",
  "pre-commit-ci",
  "allcontributors",
  "changeset-bot",
  "linear",
  "mergify",
  "kodiakhq",
  "stale",
  "welcome",
  "claude"
]);
var CHIT_CHAT_WORDS = new Set(
  "lgtm sgtm lg looks look good great nice cool neat awesome perfect excellent amazing lovely thanks thank thx ty tyvm cheers kudos you very much so a lot all for this that it to me i ok okay k kk done fixed addressed updated resolved ship merge merging merged approve approved catch agreed agree yes yep yeah sure np no problem will do now again +1 thumbsup tada work job well really just the and as is looking".split(/\s+/)
);
function isBot(login, authorType) {
  if (authorType === "Bot") return true;
  const l = login.toLowerCase();
  if (l.endsWith("[bot]")) return true;
  if (KNOWN_BOTS.has(l)) return true;
  return /(^bot[-_])|([-_]bot$)/.test(l);
}
function cleanBody(body) {
  return body.replace(/<!--[\s\S]*?-->/g, " ").split(/\r?\n/).filter((line) => !/^\s*>/.test(line)).join("\n").replace(/!\[[^\]]*\]\([^)]*\)/g, " ").replace(/<img[^>]*>/gi, " ").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}
function proseOf(body) {
  return cleanBody(body).replace(/```[\s\S]*?(```|$)/g, " ").replace(/`[^`]*`/g, " code ").replace(/:[a-z0-9_+-]+:/g, " ").replace(/https?:\/\/\S+/g, " link ").replace(/[\p{Extended_Pictographic}\u{FE0F}]/gu, " ").replace(/\s+/g, " ").trim();
}
function hasSuggestion(body) {
  return /```suggestion/.test(body);
}
function classifyNoise(c, opts = {}) {
  const login = (c.author || "").trim();
  if (!login || login.toLowerCase() === "ghost") return "deleted-user";
  if (isBot(login, c.authorType)) return "bot";
  if (login.toLowerCase() === (c.prAuthor || "").toLowerCase()) return "pr-author";
  if (opts.ignoreAuthors?.some((a) => a.toLowerCase() === login.toLowerCase())) return "ignored-author";
  if (c.path) {
    if (opts.exclude?.length && matchAny(c.path, opts.exclude)) return "excluded-path";
    if (opts.include?.length && !matchAny(c.path, opts.include)) return "excluded-path";
  }
  const cleaned = cleanBody(c.body);
  if (!cleaned) return "empty";
  if (/^\s*[/@]\S+/.test(cleaned) && cleaned.split(/\s+/).length <= 4) return "command";
  const suggestion = hasSuggestion(c.body);
  const prose = proseOf(c.body);
  const words = prose.toLowerCase().replace(/[^\p{L}\p{N}+\s'-]/gu, " ").split(/\s+/).filter(Boolean);
  if (!suggestion) {
    if (words.length === 0) return "empty";
    if (words.length <= 10 && words.every((w) => CHIT_CHAT_WORDS.has(w.replace(/'/g, "")))) return "chit-chat";
    if (prose.replace(/\s/g, "").length < 12) return "too-short";
  }
  return null;
}
function filterComments(comments, opts = {}) {
  const kept = [];
  const dropped = {};
  for (const c of comments) {
    const reason = classifyNoise(c, opts);
    if (reason) dropped[reason] = (dropped[reason] ?? 0) + 1;
    else kept.push(c);
  }
  return { kept, dropped };
}

// src/exec.ts
import { spawn } from "node:child_process";
function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, windowsHide: true });
    const out = [];
    const err = [];
    child.stdout.on("data", (d) => out.push(d));
    child.stderr.on("data", (d) => err.push(d));
    child.on("error", (e) => {
      if (e.code === "ENOENT") {
        reject(missingTool(cmd));
      } else {
        reject(e);
      }
    });
    child.on("close", (code) => {
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8")
      });
    });
    if (opts.input !== void 0) child.stdin.end(opts.input);
    else child.stdin.end();
  });
}
function missingTool(cmd) {
  if (cmd === "gh") {
    return new GhostError(
      "gh-missing",
      "GitHub CLI (gh) is not installed or not on PATH.",
      "Install it from https://cli.github.com and run `gh auth login`."
    );
  }
  if (cmd === "git") {
    return new GhostError("git-missing", "git is not installed or not on PATH.", "Install git from https://git-scm.com.");
  }
  return new GhostError("tool-missing", `Required tool "${cmd}" was not found on PATH.`);
}
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// src/github.ts
var log = (msg) => process.stderr.write(`ghost: ${msg}
`);
async function ensureGh() {
  await run("gh", ["--version"]);
  const auth = await run("gh", ["auth", "status"]);
  if (auth.code !== 0) {
    throw new GhostError(
      "gh-auth",
      "GitHub CLI is not logged in.",
      "Run `gh auth login` (the token needs `repo` read access for private repos)."
    );
  }
}
async function gitRoot(cwd) {
  const res = await run("git", ["rev-parse", "--show-toplevel"], { cwd });
  if (res.code !== 0) {
    throw new GhostError("not-git", "This directory is not inside a git repository.", "cd into your project and retry.");
  }
  return res.stdout.trim();
}
async function detectRepo(cwd, override) {
  const args = ["repo", "view", "--json", "nameWithOwner,defaultBranchRef"];
  if (override) args.splice(2, 0, override);
  const res = await run("gh", args, { cwd });
  if (res.code !== 0) {
    const err = res.stderr;
    if (/no git remotes|none of the git remotes|not a git repository|could not determine/i.test(err)) {
      throw new GhostError(
        "not-github",
        "This repository has no GitHub remote.",
        "ghost-reviewer learns from GitHub pull requests. Add a GitHub remote, or pass --repo owner/name."
      );
    }
    if (/Could not resolve to a Repository|HTTP 404/i.test(err)) {
      throw new GhostError("repo-not-found", `GitHub repository ${override ?? ""} not found or not accessible.`, "Check the name and your gh permissions.");
    }
    throw new GhostError("gh-failed", `gh repo view failed: ${err.trim()}`);
  }
  const data = JSON.parse(res.stdout);
  return { nameWithOwner: data.nameWithOwner, defaultBranch: data.defaultBranchRef?.name ?? null };
}
var RetryableError = class extends Error {
  rateLimited;
  constructor(message, rateLimited) {
    super(message);
    this.rateLimited = rateLimited;
  }
};
async function graphqlOnce(query, variables) {
  const res = await run("gh", ["api", "graphql", "--input", "-"], {
    input: JSON.stringify({ query, variables })
  });
  if (res.code === 0) return JSON.parse(res.stdout);
  const err = `${res.stderr}
${res.stdout}`;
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
async function secondsUntilGraphqlReset() {
  const res = await run("gh", ["api", "rate_limit"]);
  if (res.code !== 0) return null;
  try {
    const data = JSON.parse(res.stdout);
    if (data.resources.graphql.remaining > 0) return null;
    return Math.max(0, data.resources.graphql.reset - Math.floor(Date.now() / 1e3));
  } catch {
    return null;
  }
}
var MAX_WAIT_S = 20 * 60;
var PR_QUERY = `
query($owner: String!, $name: String!, $first: Int!, $after: String) {
  rateLimit { cost remaining resetAt }
  repository(owner: $owner, name: $name) {
    pullRequests(states: MERGED, first: $first, after: $after, orderBy: {field: UPDATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title url mergedAt updatedAt
        author { login __typename }
        reviews(first: 50) {
          nodes { databaseId body state submittedAt url author { login __typename } }
        }
        reviewThreads(first: 60) {
          nodes {
            comments(first: 20) {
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
function toComments(pr) {
  const prAuthor = pr.author?.login ?? "";
  const out = [];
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
      createdAt: r.submittedAt ?? pr.mergedAt
    });
  }
  for (const t of pr.reviewThreads.nodes) {
    for (const c of t.comments.nodes) {
      const comment = {
        id: `c_${c.databaseId}`,
        kind: "inline",
        pr: pr.number,
        prTitle: pr.title,
        prAuthor,
        author: c.author?.login ?? "",
        authorType: c.author?.__typename ?? "User",
        body: c.body,
        url: c.url,
        createdAt: c.createdAt
      };
      if (c.path) comment.path = c.path;
      if (c.diffHunk) comment.diffHunk = c.diffHunk;
      if (c.replyTo) comment.replyTo = `c_${c.replyTo.databaseId}`;
      out.push(comment);
    }
  }
  return out;
}
async function fetchMergedPrComments(opts) {
  const [owner, name] = opts.repo.split("/");
  const prs = [];
  let after = null;
  let pageSize = 10;
  let attempt = 0;
  let scanned = 0;
  while (prs.length < opts.max) {
    let page;
    try {
      page = await graphqlOnce(PR_QUERY, { owner, name, first: pageSize, after });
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
        await sleep(wait * 1e3);
      } else {
        pageSize = Math.max(1, Math.floor(pageSize / 2));
        const wait = 2 ** attempt;
        log(`GitHub hiccup, retrying in ${wait}s with page size ${pageSize}...`);
        await sleep(wait * 1e3);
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
      prs.push({ number: node.number, mergedAt: node.mergedAt, comments: toComments(node) });
      if (prs.length >= opts.max) break;
    }
    log(`fetched ${prs.length}/${opts.max} PRs (rate limit remaining: ${page.data.rateLimit.remaining})`);
    if (reachedSince || !conn.pageInfo.hasNextPage) break;
    after = conn.pageInfo.endCursor;
    if (pageSize < 10) pageSize = Math.min(10, pageSize * 2);
    const rl = page.data.rateLimit;
    if (rl.remaining < Math.max(20, rl.cost * 3)) {
      const wait = Math.max(0, Math.ceil((Date.parse(rl.resetAt) - Date.now()) / 1e3)) + 5;
      if (wait > MAX_WAIT_S) {
        log(`rate limit nearly exhausted; resets in ${Math.ceil(wait / 60)} min. Stopping early.`);
        return { prs, truncated: true, scanned };
      }
      log(`rate limit low, pausing ${wait}s until reset...`);
      await sleep(wait * 1e3);
    }
  }
  return { prs, truncated: false, scanned };
}

// src/learn.ts
async function runFetch(args) {
  await ensureGh();
  const root = await gitRoot(args.cwd);
  const repo = await detectRepo(root, args.repo);
  const p = paths(root);
  const cfg = loadConfig(p);
  const existingRules = loadRules(p);
  let state = loadState(p, repo.nameWithOwner);
  if (args.full || state.repo && state.repo !== repo.nameWithOwner) {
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
    since: full ? null : state.lastMergedAt
  });
  if (full && result.prs.length === 0) {
    throw new GhostError(
      "no-prs",
      `No merged pull requests found in ${repo.nameWithOwner}.`,
      "ghost-reviewer needs PR review history. Come back once your team has merged a few reviewed PRs."
    );
  }
  const all = result.prs.flatMap((pr) => pr.comments);
  const { kept, dropped } = filterComments(all, cfg);
  const known = new Set(loadComments(p).map((c) => c.id));
  const fresh = kept.filter((c) => !known.has(c.id));
  appendJsonl(p.comments, fresh);
  const pendingMap = new Map(readJsonl(p.pending).map((c) => [c.id, c]));
  for (const c of fresh) pendingMap.set(c.id, c);
  const pending = [...pendingMap.values()];
  writeJsonl(p.pending, pending);
  for (const pr of result.prs) {
    state.processedPrs.push(pr.number);
    if (!state.lastMergedAt || pr.mergedAt > state.lastMergedAt) state.lastMergedAt = pr.mergedAt;
  }
  for (const [k, v] of Object.entries(dropped)) state.dropped[k] = (state.dropped[k] ?? 0) + v;
  state.fetchedAt = (/* @__PURE__ */ new Date()).toISOString();
  writeJson(p.state, state);
  const batches = writeBatches(p, pending, cfg.batchSize);
  return {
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
    mode: full ? "full" : "incremental"
  };
}
var MAX_BODY = 500;
var HUNK_LINES = 6;
function formatComment(c) {
  const where = c.path ? ` ${c.path}` : " (PR-level review)";
  const reply = c.replyTo ? ` reply-to:${c.replyTo}` : "";
  let body = cleanBody(c.body).replace(/\n+/g, " \u23CE ");
  if (body.length > MAX_BODY) body = body.slice(0, MAX_BODY) + "\u2026";
  const lines = [`[${c.id}] PR#${c.pr} @${c.author}${where}${reply}`, `  ${body}`];
  if (c.diffHunk) {
    const hunk = c.diffHunk.split("\n").filter((l) => !l.startsWith("@@")).slice(-HUNK_LINES).map((l) => `  | ${l.length > 160 ? l.slice(0, 160) + "\u2026" : l}`);
    lines.push(...hunk);
  }
  return lines.join("\n");
}
function buildBatches(comments, size) {
  const dirOf = (c) => (c.path ?? "~").split("/").slice(0, 2).join("/");
  const sorted = [...comments].sort((a, b) => {
    const da = dirOf(a);
    const db = dirOf(b);
    return da === db ? a.pr - b.pr || a.id.localeCompare(b.id) : da.localeCompare(db);
  });
  const out = [];
  for (let i = 0; i < sorted.length; i += size) out.push(sorted.slice(i, i + size));
  return out;
}
function writeBatches(p, pending, size) {
  rmSync(p.batches, { recursive: true, force: true });
  mkdirSync2(p.batches, { recursive: true });
  const batches = buildBatches(pending, Math.max(10, size));
  const files = [];
  batches.forEach((batch, i) => {
    const file = join2(p.batches, `${String(i + 1).padStart(3, "0")}.md`);
    const header = `# ghost-reviewer batch ${i + 1}/${batches.length} (${batch.length} comments)
# Format: [comment-id] PR#number @reviewer path, then the comment, then "|" lines of the code it was left on.

`;
    writeText(file, header + batch.map(formatComment).join("\n\n") + "\n");
    files.push(file);
  });
  return files;
}

// src/cli.ts
function parseArgs(argv) {
  const out = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) {
        out.flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const next = argv[i + 1];
        if (next !== void 0 && !next.startsWith("--")) {
          out.flags[a.slice(2)] = next;
          i++;
        } else {
          out.flags[a.slice(2)] = true;
        }
      }
    } else {
      out._.push(a);
    }
  }
  return out;
}
function intFlag(flags, name) {
  const v = flags[name];
  if (v === void 0 || v === true) return void 0;
  const n = Number.parseInt(String(v), 10);
  if (!Number.isFinite(n) || n <= 0) throw new GhostError("bad-flag", `--${name} must be a positive integer, got "${String(v)}".`);
  return n;
}
function strFlag(flags, name) {
  const v = flags[name];
  return typeof v === "string" ? v : void 0;
}
var HELP = `ghost \u2014 learn your team's review rules from GitHub PR history

Usage: ghost <command> [options]

Commands:
  fetch [--prs N] [--full] [--repo owner/name]
        Download review comments of merged PRs, filter noise, write batches for clustering.
`;
var commands = {
  async fetch(args) {
    const summary = await runFetch({
      cwd: process.cwd(),
      prs: intFlag(args.flags, "prs"),
      full: args.flags.full === true,
      repo: strFlag(args.flags, "repo")
    });
    process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
  }
};
async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._.shift();
  if (!cmd || cmd === "help" || args.flags.help) {
    process.stdout.write(HELP);
    return;
  }
  const handler = commands[cmd];
  if (!handler) throw new GhostError("unknown-command", `Unknown command "${cmd}".`, "Run `ghost help`.");
  await handler(args);
}
main().catch((err) => {
  process.stderr.write(formatError(err) + "\n");
  process.exit(1);
});
export {
  intFlag,
  parseArgs,
  strFlag
};
