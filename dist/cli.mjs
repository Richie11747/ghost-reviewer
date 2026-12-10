#!/usr/bin/env node

// src/cli.ts
import { existsSync as existsSync5, readFileSync as readFileSync6, rmSync as rmSync4 } from "node:fs";
import { basename as basename2, dirname as dirname3 } from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";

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
function extOf(path) {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1) : "";
}
function deriveGlobs(paths2) {
  const clean = paths2.map(normalizePath).filter(Boolean);
  if (clean.length === 0) return ["**"];
  const groups = /* @__PURE__ */ new Map();
  for (const p of clean) {
    const key = p.split("/").slice(0, -1).slice(0, 2).join("/");
    if (!groups.has(key)) groups.set(key, /* @__PURE__ */ new Set());
    groups.get(key).add(extOf(p));
  }
  if (groups.size > 4) {
    const exts = new Set(clean.map(extOf));
    if (exts.has("") || exts.size > 3) return ["**"];
    return [...exts].sort().map((e) => `**/*.${e}`);
  }
  const out = [];
  for (const [dir, exts] of [...groups.entries()].sort()) {
    const only = exts.size === 1 ? [...exts][0] : "";
    const tail = only ? `**/*.${only}` : "**";
    out.push(dir ? `${dir}/${tail}` : tail);
  }
  return out;
}

// src/check.ts
var MAX_PATTERN_LENGTH = 300;
var MAX_LINE_LENGTH = 2e3;
function checkProblem(check) {
  const { forbid, require: require2 } = check;
  if (forbid === void 0 === (require2 === void 0)) return 'needs exactly one of "forbid" or "require"';
  const pattern = forbid ?? require2;
  if (typeof pattern !== "string" || !pattern.trim()) return "pattern must be a non-empty string";
  if (pattern.length > MAX_PATTERN_LENGTH) return `pattern longer than ${MAX_PATTERN_LENGTH} characters`;
  let re;
  try {
    re = new RegExp(pattern, check.ignoreCase ? "im" : "m");
  } catch (e) {
    return `invalid regex: ${e.message}`;
  }
  if (re.test("")) return "pattern matches an empty string, so it can't tell good code from bad";
  if (/\([^)]*[+*][^)]*\)[+*{]/.test(pattern)) return "nested quantifiers like (a+)+ risk catastrophic backtracking";
  return null;
}
var cache2 = /* @__PURE__ */ new Map();
function compile(check) {
  const pattern = check.forbid ?? check.require ?? "";
  const key = `${check.ignoreCase ? "i" : ""}|${check.forbid !== void 0 ? "f" : "r"}|${pattern}`;
  let re = cache2.get(key);
  if (re === void 0) {
    re = checkProblem(check) ? null : new RegExp(pattern, check.ignoreCase ? "im" : "m");
    cache2.set(key, re);
  }
  return re;
}
function checksFor(path, rules) {
  return rules.filter((r) => r.status === "active" && r.check && compile(r.check) && matchAny(path, r.globs));
}
var IGNORE_LINE = /ghost-ignore(?!-file)\b:?\s*([A-Za-z0-9_,\s-]*)/;
var IGNORE_FILE = /ghost-ignore-file\b:?\s*([A-Za-z0-9_,\s-]*)/g;
function idsOf(list) {
  return (list ?? "").split(/[\s,]+/).filter(Boolean);
}
function lineIgnores(text, ruleId) {
  const m = text?.match(IGNORE_LINE);
  if (!m) return false;
  const ids = idsOf(m[1]);
  return ids.length === 0 || ids.includes(ruleId);
}
function fileIgnores(text, ruleId) {
  for (const m of text.matchAll(IGNORE_FILE)) {
    const ids = idsOf(m[1]);
    if (ids.length === 0 || ids.includes(ruleId)) return true;
  }
  return false;
}
function fromDiff(f, content) {
  const added = [];
  for (const h of f.hunks) {
    let prev;
    for (const l of h.lines) {
      if (l.type === "+" && l.newLine !== void 0) added.push({ line: l.newLine, text: l.text, prev });
      if (l.type !== "-") prev = l.text;
    }
  }
  return { path: f.path, added, isNew: f.status === "added", content };
}
function checkChange(input, rules) {
  const out = [];
  const applicable = checksFor(input.path, rules);
  if (!applicable.length) return out;
  const whole = input.content ?? input.added.map((a) => a.text).join("\n");
  for (const rule of applicable) {
    const check = rule.check;
    const re = compile(check);
    if (fileIgnores(whole, rule.id)) continue;
    const base = { ruleId: rule.id, title: rule.title, severity: check.severity, path: input.path, message: check.message?.trim() || rule.title };
    if (check.forbid !== void 0) {
      for (const a of input.added) {
        const text = a.text.length > MAX_LINE_LENGTH ? a.text.slice(0, MAX_LINE_LENGTH) : a.text;
        if (!re.test(text)) continue;
        if (lineIgnores(a.text, rule.id) || lineIgnores(a.prev, rule.id)) continue;
        out.push({ ...base, line: a.line, text: a.text.trim().slice(0, 200) });
      }
    } else if (input.isNew || check.allFiles && input.content !== void 0) {
      if (whole.trim() && !re.test(whole)) out.push({ ...base, line: 1, text: null });
    }
  }
  return out.sort((a, b) => a.line - b.line || a.ruleId.localeCompare(b.ruleId));
}
function measureCheck(check, files) {
  const re = compile(check);
  if (!re) return { files: 0, conforming: 0 };
  let conforming = 0;
  for (const f of files) {
    if (check.forbid !== void 0) {
      const bad = f.content.split(/\r?\n/).some((l) => re.test(l.length > MAX_LINE_LENGTH ? l.slice(0, MAX_LINE_LENGTH) : l) && !IGNORE_LINE.test(l));
      if (!bad) conforming++;
    } else if (re.test(f.content)) conforming++;
  }
  return { files: files.length, conforming };
}
function severityFor(measured, threshold, minFiles = 3) {
  if (!measured || measured.files < minFiles) return "warning";
  return measured.conforming / measured.files >= threshold ? "error" : "warning";
}
function summarize(violations, files, rulesWithChecks) {
  return {
    files,
    rulesWithChecks,
    errors: violations.filter((v) => v.severity === "error").length,
    warnings: violations.filter((v) => v.severity === "warning").length
  };
}
var plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
function formatText(violations, s, what) {
  if (!s.rulesWithChecks) {
    return `ghost check: no enforceable team rules yet (${what}). Learn some with /ghost:learn --from-code.
`;
  }
  if (!violations.length) return `ghost check: \u2713 ${plural(s.files, "changed file")} pass ${plural(s.rulesWithChecks, "team rule check")} (${what})
`;
  const out = [];
  let file = "";
  for (const v of violations) {
    if (v.path !== file) {
      file = v.path;
      out.push(file === violations[0].path ? v.path : `
${v.path}`);
    }
    out.push(`  ${String(v.line).padStart(4)}  ${v.severity === "error" ? "error  " : "warning"}  ${v.message}  [${v.ruleId}]`);
    if (v.text) out.push(`        \u2502 ${v.text}`);
  }
  out.push("", `ghost check: ${plural(s.errors, "error")}, ${plural(s.warnings, "warning")} in ${plural(s.files, "changed file")} (${what})`);
  if (s.errors) {
    out.push(
      "Fix them, or mark a deliberate exception in the code: `ghost-ignore: <rule-id> (reason)`.",
      "Skip once: `git push --no-verify`. Turn a rule into a warning: `ghost-reviewer advise <rule-id>`."
    );
  }
  return out.join("\n") + "\n";
}
function ghEscape(s, prop = false) {
  let out = s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  if (prop) out = out.replace(/:/g, "%3A").replace(/,/g, "%2C");
  return out;
}
function formatGithub(violations, s, what) {
  const lines = violations.map(
    (v) => `::${v.severity} file=${ghEscape(v.path, true)},line=${v.line},title=${ghEscape(`ghost: ${v.ruleId}`, true)}::${ghEscape(v.message)}`
  );
  lines.push(`ghost check: ${plural(s.errors, "error")}, ${plural(s.warnings, "warning")} in ${plural(s.files, "changed file")} (${what})`);
  return lines.join("\n") + "\n";
}
function formatJson(violations, s, what) {
  return JSON.stringify({ checked: what, summary: s, violations }, null, 2) + "\n";
}
function shouldFail(s, failOn) {
  if (failOn === "never") return false;
  return failOn === "warning" ? s.errors + s.warnings > 0 : s.errors > 0;
}

// src/enforce.ts
import { chmodSync, copyFileSync, existsSync as existsSync2, readFileSync as readFileSync3, renameSync, rmSync, writeFileSync as writeFileSync2 } from "node:fs";
import { join as join3, resolve } from "node:path";

// src/store.ts
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";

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
  Please report this at https://github.com/Richie11747/ghost-reviewer/issues`;
}

// src/store.ts
function paths(root) {
  const dir = join(root, ".claude", "ghost");
  const cache3 = join(dir, "cache");
  return {
    dir,
    config: join(dir, "config.json"),
    rulesJson: join(dir, "rules.json"),
    rulesMd: join(dir, "rules.md"),
    statsMd: join(dir, "stats.md"),
    cache: cache3,
    comments: join(cache3, "comments.jsonl"),
    pending: join(cache3, "pending.jsonl"),
    state: join(cache3, "state.json"),
    batches: join(cache3, "batches"),
    codeFiles: join(cache3, "code-files.json"),
    codeBatches: join(cache3, "code-batches")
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
function emptyRules(repo) {
  return {
    version: 1,
    repo,
    generatedAt: (/* @__PURE__ */ new Date(0)).toISOString(),
    source: { prsScanned: 0, commentsKept: 0, lastMergedAt: null },
    rules: []
  };
}
function loadRules(p) {
  const data = readJson(p.rulesJson, null);
  if (data && data.version !== 1) {
    throw new GhostError("rules-version", `Unsupported rules.json version ${String(data.version)}.`, "Update the ghost plugin.");
  }
  return data;
}
function requireRules(p) {
  const rules = loadRules(p);
  if (!rules || rules.rules.length === 0) {
    throw new GhostError("no-rules", "No rules found in .claude/ghost/rules.json.", "Run /ghost:learn first.");
  }
  return rules;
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
  batchSize: 120,
  minCodeFiles: 3,
  scanMaxFiles: 300,
  scanLinesPerFile: 150,
  scanBatchLines: 3500,
  failOn: "error",
  enforceThreshold: 0.95
};
function loadConfig(p) {
  const user = readJson(p.config, {});
  return { ...DEFAULT_CONFIG, ...user };
}

// src/diff.ts
import { readFileSync as readFileSync2, statSync } from "node:fs";
import { join as join2 } from "node:path";

// src/exec.ts
import { spawn } from "node:child_process";
function run(cmd, args, opts = {}) {
  return new Promise((resolve2, reject) => {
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
      resolve2({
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

// src/merge.ts
var HALF_LIFE_DAYS = 180;
var DUPLICATE_TITLE_SIMILARITY = 0.6;
var CODE_WEIGHT_PER_FILE = 0.25;
var CODE_WEIGHT_FILES = 20;
var MAX_CODE_REFS = 30;
function slugify(s) {
  return s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "") || "rule";
}
var STOP = new Set("a an the of to in on for with and or use using always never do dont don't not be is are should must prefer avoid".split(" "));
function tokens(s) {
  return new Set(
    s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w && !STOP.has(w)).map((w) => w.length > 4 && w.endsWith("ies") ? w.slice(0, -3) + "y" : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w)
  );
}
function titleSimilarity(a, b) {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}
function validateClusterFile(data, source = "clusters") {
  const fail = (msg) => {
    throw new GhostError(
      "bad-clusters",
      `${source}: ${msg}`,
      'Expected {"ops":[{"op":"create"|"update","id":"kebab-id","commentIds":["c_1"]} or {..., "codeRefs":["src/a.ts:12"]}]}'
    );
  };
  if (!data || typeof data !== "object" || !Array.isArray(data.ops)) fail('missing "ops" array');
  const ops = data.ops;
  ops.forEach((op, i) => {
    const at = `ops[${i}]`;
    if (op.op !== "create" && op.op !== "update") fail(`${at}.op must be "create" or "update"`);
    if (typeof op.id !== "string" || !op.id.trim()) fail(`${at}.id must be a non-empty string`);
    const strings = (v) => v === void 0 || Array.isArray(v) && v.every((c) => typeof c === "string");
    if (!strings(op.commentIds)) fail(`${at}.commentIds must be an array of strings`);
    if (!strings(op.codeRefs)) fail(`${at}.codeRefs must be an array of "path:line" strings`);
    if (op.op === "create" && (typeof op.title !== "string" || typeof op.description !== "string")) {
      fail(`${at}: "create" needs "title" and "description"`);
    }
    if (op.globs !== void 0 && (!Array.isArray(op.globs) || op.globs.some((g) => typeof g !== "string"))) fail(`${at}.globs must be an array of strings`);
    if (op.code !== void 0 && (typeof op.code !== "object" || op.code === null)) fail(`${at}.code must be an object {bad, good}`);
    if (op.check !== void 0 && (typeof op.check !== "object" || op.check === null || Array.isArray(op.check))) fail(`${at}.check must be an object {"forbid"|"require": "regex", ...}`);
    if (!op.commentIds?.length && !op.codeRefs?.length) fail(`${at} needs "commentIds" (from review batches) or "codeRefs" (from code batches)`);
  });
  return { ops };
}
function evidenceOf(c) {
  const ref = { id: c.id, pr: c.pr, reviewer: c.author, date: c.createdAt.slice(0, 10) };
  if (c.path) ref.path = c.path;
  return ref;
}
function parseCodeRef(ref) {
  const m = ref.trim().match(/^(.+?)(?::|#L)(\d+)(?:[-:,].*)?$/);
  if (!m) return null;
  const line = Number(m[2]);
  return line > 0 ? { path: normalizePath(m[1].replace(/^\.\//, "")), line } : null;
}
function uniqueId(base, taken) {
  let id = slugify(base);
  for (let n = 2; taken.has(id); n++) id = `${slugify(base)}-${n}`;
  return id;
}
function cleanGlobs(globs) {
  return [...new Set((globs ?? []).map((g) => normalizePath(g.trim())).filter(Boolean))];
}
function cleanCode(code) {
  if (!code) return void 0;
  const out = {};
  if (typeof code.bad === "string" && code.bad.trim()) out.bad = code.bad.trim();
  if (typeof code.good === "string" && code.good.trim()) out.good = code.good.trim();
  return out.bad || out.good ? out : void 0;
}
function applyOps(file, ops, ctx) {
  const report = { created: [], updated: [], dedupedIntoExisting: [], unknownCommentIds: [], unknownCodeRefs: [], skipped: [], badChecks: [], checks: [] };
  const touched = /* @__PURE__ */ new Set();
  const rules = file.rules.map((r) => {
    const copy = { ...r, evidence: [...r.evidence], globs: [...r.globs] };
    if (r.codeEvidence) copy.codeEvidence = [...r.codeEvidence];
    if (r.check) copy.check = { ...r.check };
    return copy;
  });
  const byId = new Map(rules.map((r) => [r.id, r]));
  for (const op of ops) {
    const evidence = [];
    for (const cid of op.commentIds ?? []) {
      const c = ctx.comments.get(cid);
      if (c) evidence.push(evidenceOf(c));
      else report.unknownCommentIds.push(cid);
    }
    const codeEvidence = [];
    for (const raw of op.codeRefs ?? []) {
      const ref = parseCodeRef(raw);
      const lines = ref ? ctx.codeFiles?.get(ref.path) : void 0;
      if (!ref || lines === void 0 || ref.line > lines) {
        report.unknownCodeRefs.push(raw);
        continue;
      }
      const snippet = ctx.snippet?.(ref.path, ref.line);
      codeEvidence.push(snippet ? { ...ref, snippet } : ref);
    }
    if (!evidence.length && !codeEvidence.length) {
      report.skipped.push({ id: op.id, reason: op.codeRefs?.length ? "no code refs to files read by the last scan" : "no known comment ids" });
      continue;
    }
    let target = byId.get(op.id) ?? byId.get(slugify(op.id));
    if (!target && op.title) {
      let best = null;
      for (const r of rules) {
        const score = titleSimilarity(op.title, r.title);
        if (score >= DUPLICATE_TITLE_SIMILARITY && (!best || score > best.score)) best = { rule: r, score };
      }
      if (best) {
        target = best.rule;
        report.dedupedIntoExisting.push({ proposed: op.id, into: best.rule.id });
      }
    }
    if (target) {
      const have = new Set(target.evidence.map((e) => e.id));
      for (const e of evidence) if (!have.has(e.id)) target.evidence.push(e);
      if (codeEvidence.length) target.codeEvidence = [...target.codeEvidence ?? [], ...codeEvidence];
      target.globs = [.../* @__PURE__ */ new Set([...target.globs, ...cleanGlobs(op.globs)])];
      if (op.description?.trim()) target.description = op.description.trim();
      const code2 = cleanCode(op.code);
      if (code2 && !target.code) target.code = code2;
      const check2 = cleanCheck(op, report);
      if (check2 && !target.check?.pinned) target.check = check2;
      if (!report.updated.includes(target.id)) report.updated.push(target.id);
      touched.add(target.id);
      continue;
    }
    if (!op.title || !op.description) {
      report.skipped.push({ id: op.id, reason: `"update" for unknown rule and no title/description to create it` });
      continue;
    }
    const rule = {
      id: uniqueId(op.id, new Set(byId.keys())),
      title: op.title.trim(),
      description: op.description.trim(),
      globs: cleanGlobs(op.globs),
      weight: 0,
      occurrences: 0,
      reviewers: [],
      firstSeen: "",
      lastSeen: "",
      examples: [],
      evidence: dedupeEvidence(evidence),
      status: "candidate"
    };
    if (codeEvidence.length) rule.codeEvidence = codeEvidence;
    const code = cleanCode(op.code);
    if (code) rule.code = code;
    const check = cleanCheck(op, report);
    if (check) rule.check = check;
    rules.push(rule);
    touched.add(rule.id);
    byId.set(rule.id, rule);
    report.created.push(rule.id);
  }
  const recomputed = rules.map((r) => recompute(r, ctx));
  for (const r of recomputed) {
    if (!r.check || !touched.has(r.id)) continue;
    measureInto(r, ctx);
    if (r.check.measured) report.checks.push({ id: r.id, severity: r.check.severity, files: r.check.measured.files, conforming: r.check.measured.conforming });
  }
  return { file: { ...file, rules: sortRules(recomputed), generatedAt: ctx.now.toISOString() }, report };
}
function cleanCheck(op, report) {
  if (!op.check) return void 0;
  const problem = checkProblem(op.check);
  if (problem) {
    report.badChecks.push({ id: op.id, problem });
    return void 0;
  }
  const out = { severity: "warning" };
  if (typeof op.check.forbid === "string") out.forbid = op.check.forbid;
  if (typeof op.check.require === "string") out.require = op.check.require;
  if (op.check.ignoreCase === true) out.ignoreCase = true;
  if (op.check.allFiles === true) out.allFiles = true;
  if (typeof op.check.message === "string" && op.check.message.trim()) out.message = op.check.message.trim();
  return out;
}
function measureInto(rule, ctx) {
  if (!rule.check || !ctx.measure) return;
  const m = ctx.measure(rule.globs, rule.check);
  rule.check.measured = { files: m.files, conforming: m.conforming, at: ctx.now.toISOString().slice(0, 10) };
  if (!rule.check.pinned) rule.check.severity = severityFor(m, ctx.enforceThreshold ?? 0.95);
}
function dedupeEvidence(evidence) {
  const seen = /* @__PURE__ */ new Map();
  for (const e of evidence) if (!seen.has(e.id)) seen.set(e.id, e);
  return [...seen.values()];
}
function dedupeCodeEvidence(refs) {
  const seen = /* @__PURE__ */ new Map();
  for (const r of refs) {
    const key = `${r.path}:${r.line}`;
    const prev = seen.get(key);
    if (!prev || !prev.snippet && r.snippet) seen.set(key, r);
  }
  const all = [...seen.values()].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  const firstPerFile = [];
  const rest = [];
  const files = /* @__PURE__ */ new Set();
  for (const r of all) (files.has(r.path) ? rest : firstPerFile).push(r), files.add(r.path);
  return [...firstPerFile, ...rest].slice(0, MAX_CODE_REFS).sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
}
function codeFileCount(rule) {
  return new Set((rule.codeEvidence ?? []).map((r) => r.path)).size;
}
function computeWeight(evidence, now) {
  const reviewers = new Set(evidence.map((e) => e.reviewer.toLowerCase())).size;
  let recency = 0;
  for (const e of evidence) {
    const ageDays = Math.max(0, (now.getTime() - Date.parse(e.date)) / 864e5);
    recency += Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
  }
  return Math.round(recency * (1 + 0.5 * Math.max(0, reviewers - 1)) * 100) / 100;
}
function quoteOf(body) {
  const prose = cleanBody(body).replace(/```[\s\S]*?(```|$)/g, " ").replace(/\s+/g, " ").trim();
  if (prose.length <= 200) return prose;
  const cut = prose.slice(0, 200);
  const sentenceEnd = cut.search(/[.!?](?=\s)[^.!?]*$/);
  return (sentenceEnd > 80 ? cut.slice(0, sentenceEnd + 1) : cut.replace(/\s+\S*$/, "")) + "\u2026";
}
function pickExamples(evidence, comments, fallback) {
  const available = evidence.map((e) => comments.get(e.id)).filter((c) => Boolean(c));
  if (!available.length) return fallback;
  available.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || quoteOf(b.body).length - quoteOf(a.body).length);
  const out = [];
  const prs = /* @__PURE__ */ new Set();
  for (const c of available) {
    if (prs.has(c.pr)) continue;
    const quote = quoteOf(c.body);
    if (quote.length < 15) continue;
    prs.add(c.pr);
    out.push({ pr: c.pr, url: c.url, reviewer: c.author, quote });
    if (out.length === 3) break;
  }
  return out.length ? out : fallback;
}
function recompute(rule, ctx) {
  const evidence = dedupeEvidence(rule.evidence).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const counts = /* @__PURE__ */ new Map();
  for (const e of evidence) counts.set(e.reviewer, (counts.get(e.reviewer) ?? 0) + 1);
  const reviewers = [...counts.entries()].map(([login, count]) => ({ login, count })).sort((a, b) => b.count - a.count || a.login.localeCompare(b.login));
  const codeEvidence = rule.codeEvidence?.length ? dedupeCodeEvidence(rule.codeEvidence) : void 0;
  const files = codeFileCount({ codeEvidence });
  const globs = rule.globs.length ? rule.globs : deriveGlobs([...evidence.map((e) => e.path ?? ""), ...(codeEvidence ?? []).map((r) => r.path)].filter(Boolean));
  const distinctPrs = new Set(evidence.map((e) => e.pr)).size;
  const recurring = evidence.length > 0 && distinctPrs >= ctx.minOccurrences || files >= (ctx.minCodeFiles ?? 3);
  const status = rule.status === "muted" ? "muted" : recurring ? "active" : "candidate";
  const codeWeight = Math.min(files, CODE_WEIGHT_FILES) * CODE_WEIGHT_PER_FILE;
  const out = {
    ...rule,
    globs,
    evidence,
    occurrences: evidence.length,
    reviewers,
    firstSeen: evidence[0]?.date ?? "",
    lastSeen: evidence[evidence.length - 1]?.date ?? "",
    weight: Math.round((computeWeight(evidence, ctx.now) + codeWeight) * 100) / 100,
    examples: pickExamples(evidence, ctx.comments, rule.examples),
    status
  };
  if (codeEvidence) out.codeEvidence = codeEvidence;
  else delete out.codeEvidence;
  return out;
}
var STATUS_ORDER = { active: 0, candidate: 1, muted: 2 };
function sortRules(rules) {
  return [...rules].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.weight - a.weight || a.id.localeCompare(b.id));
}
function batchCommentIds(batchText) {
  return [...batchText.matchAll(/^\[([cr]_\d+)\]/gm)].map((m) => m[1]);
}
function rulesIndex(file) {
  const rules = (file?.rules ?? []).filter((r) => r.status !== "muted");
  if (!rules.length) return "(no rules yet: every theme will be a new rule)";
  return rules.map((r) => {
    const files = codeFileCount(r);
    const seen = [r.occurrences ? `${r.occurrences}x in reviews` : "", files ? `${files} files in code` : ""].filter(Boolean).join(", ");
    const check = r.check ? ` | check: ${r.check.forbid !== void 0 ? "forbid" : "require"} (${r.check.severity})` : "";
    return `- ${r.id} | ${r.title} | ${r.globs.join(", ")} | ${seen}${check}${r.status === "candidate" ? " (candidate)" : ""}`;
  }).join("\n");
}

// src/render.ts
function fence(code, lang = "") {
  const ticks = code.includes("```") ? "````" : "```";
  return `${ticks}${lang}
${code}
${ticks}`;
}
function langOf(globs) {
  const m = globs.join(" ").match(/\*\.(\w+)/);
  const ext = m?.[1] ?? "";
  const map = { ts: "ts", tsx: "tsx", js: "js", jsx: "jsx", py: "python", go: "go", rs: "rust", rb: "ruby", java: "java", kt: "kotlin", cs: "csharp", php: "php", swift: "swift", md: "markdown" };
  return map[ext] ?? "";
}
function reviewerList(rule, max = 3) {
  const shown = rule.reviewers.slice(0, max).map((r) => `@${r.login} (${r.count})`);
  const rest = rule.reviewers.length - shown.length;
  return shown.join(", ") + (rest > 0 ? ` +${rest} more` : "");
}
function provenance(rule) {
  const parts = [];
  if (rule.occurrences) parts.push(`${rule.occurrences} comments`, reviewerList(rule), `${rule.firstSeen} \u2192 ${rule.lastSeen}`);
  const files = codeFileCount(rule);
  if (files) parts.push(`followed in ${files} file${files === 1 ? "" : "s"} of the code`);
  return parts.join(" \xB7 ");
}
function describeCheck(rule) {
  const c = rule.check;
  if (!c) return null;
  const pat = (c.forbid ?? c.require ?? "").replace(/`/g, "'");
  const what = c.forbid !== void 0 ? `forbids \`${pat}\` in added lines` : `${c.allFiles ? "changed" : "new"} files must match \`${pat}\``;
  const level = c.severity === "error" ? "**enforced** (blocks edits, pushes and CI)" : "advisory (reported, never blocks)";
  const m = c.measured;
  const measured = m ? ` \xB7 ${m.files ? Math.round(m.conforming / m.files * 100) : 0}% of ${m.files} existing files conform (${m.at})` : "";
  return `${what} \xB7 ${level}${c.pinned ? ", pinned" : ""}${measured}`;
}
function renderRule(rule, index) {
  const lines = [
    `### ${index}. ${rule.title}`,
    "",
    `\`${rule.id}\` \xB7 weight **${rule.weight}** \xB7 ${provenance(rule)}`,
    "",
    `**Applies to:** ${rule.globs.map((g) => `\`${g}\``).join(", ")}`,
    "",
    rule.description
  ];
  const check = describeCheck(rule);
  if (check) lines.push("", `**Automatic check:** ${check}`);
  if (rule.code?.bad || rule.code?.good) {
    const lang = langOf(rule.globs);
    if (rule.code.bad) lines.push("", "Avoid:", "", fence(rule.code.bad, lang));
    if (rule.code.good) lines.push("", "Prefer:", "", fence(rule.code.good, lang));
  }
  if (rule.examples.length) {
    lines.push("", "Evidence:");
    for (const ex of rule.examples) lines.push(`- [PR #${ex.pr}](${ex.url}) @${ex.reviewer}: "${ex.quote.replace(/\n/g, " ")}"`);
  }
  const refs = (rule.codeEvidence ?? []).filter((c, i, all) => all.findIndex((o) => o.path === c.path) === i).slice(0, 3);
  if (refs.length) {
    lines.push("", "In the code:");
    for (const c of refs) lines.push(`- \`${c.path}:${c.line}\`${c.snippet ? `: \`${c.snippet.replace(/`/g, "'")}\`` : ""}`);
  }
  return lines.join("\n");
}
function learnedFrom(file) {
  const parts = [];
  if (file.source.prsScanned) parts.push(`${file.source.prsScanned} merged PRs and ${file.source.commentsKept} human review comments`);
  if (file.source.filesScanned) parts.push(`${file.source.filesScanned} source files`);
  return parts.join(" and ") || "this repository";
}
function renderRulesMd(file) {
  const active = file.rules.filter((r) => r.status === "active");
  const candidates = file.rules.filter((r) => r.status === "candidate");
  const muted = file.rules.filter((r) => r.status === "muted");
  const out = [
    `# Team review rules: ${file.repo}`,
    "",
    `> Learned by [ghost-reviewer](https://github.com/Richie11747/ghost-reviewer) from ${learnedFrom(file)}. Generated ${file.generatedAt.slice(0, 10)}. Edit \`rules.json\` (or set \`"status": "muted"\`) to adjust; re-run \`/ghost:learn\` to update.`,
    "",
    `**${active.length} active rule${active.length === 1 ? "" : "s"}**, ranked by weight (recent comments from more reviewers, and conventions followed across more files, count more).`,
    ""
  ];
  active.forEach((r, i) => out.push(renderRule(r, i + 1), ""));
  if (candidates.length) {
    out.push(`## Candidates (${candidates.length})`, "", "Themes seen in a single PR or in only a few files so far. They become active when reviewers raise them in another PR or more of the code follows them.", "");
    for (const r of candidates) out.push(`- \`${r.id}\`: ${r.title} (${r.globs.join(", ")})`);
    out.push("");
  }
  if (muted.length) {
    out.push(`## Muted (${muted.length})`, "");
    for (const r of muted) out.push(`- \`${r.id}\`: ${r.title}`);
    out.push("");
  }
  return out.join("\n");
}

// src/diff.ts
function parseUnifiedDiff(text) {
  const files = [];
  let cur = null;
  let hunk = null;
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
    }
  }
  return files.filter((f) => f.path);
}
function untrackedAsDiff(path, content) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return {
    path: normalizePath(path),
    status: "added",
    binary: false,
    hunks: [{ header: `@@ -0,0 +1,${lines.length} @@ (untracked)`, lines: lines.map((text, i) => ({ type: "+", text, newLine: i + 1 })) }]
  };
}
var DIFF_FLAGS = ["-U3", "--no-color", "--no-ext-diff", "--find-renames"];
async function git(root, args) {
  const res = await run("git", args, { cwd: root });
  return res.code === 0 ? res.stdout : null;
}
async function resolveBase(root, explicit) {
  const candidates = [];
  if (explicit) candidates.push(explicit);
  else {
    const originHead = (await git(root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]))?.trim();
    if (originHead) candidates.push(originHead);
    candidates.push("origin/main", "origin/master", "main", "master");
  }
  for (const c of candidates) {
    if (await git(root, ["rev-parse", "--verify", "--quiet", `${c}^{commit}`]) !== null) return c;
  }
  throw new GhostError(
    "no-base",
    explicit ? `Base branch "${explicit}" does not exist.` : "Could not detect the base branch (tried origin/HEAD, main, master).",
    'Pass --base <branch>, use --staged, or set "baseBranch" in .claude/ghost/config.json.'
  );
}
async function collectDiff(root, opts) {
  if (opts.staged) {
    const out2 = await git(root, ["diff", "--cached", ...DIFF_FLAGS]);
    if (out2 === null) throw new GhostError("git-diff", "git diff --cached failed.");
    return { description: "staged changes", files: parseUnifiedDiff(out2) };
  }
  const base = await resolveBase(root, opts.base ?? null);
  const mergeBase = (await git(root, ["merge-base", "HEAD", base]))?.trim();
  if (!mergeBase) throw new GhostError("no-merge-base", `No common ancestor between HEAD and ${base}.`, "Pass --base <branch> or use --staged.");
  const out = await git(root, ["diff", mergeBase, ...DIFF_FLAGS]);
  if (out === null) throw new GhostError("git-diff", `git diff ${mergeBase} failed.`);
  const files = parseUnifiedDiff(out);
  const untracked = await git(root, ["ls-files", "--others", "--exclude-standard"]) ?? "";
  for (const rel of untracked.split("\n").map((s) => s.trim()).filter(Boolean)) {
    try {
      const abs = join2(root, rel);
      if (statSync(abs).size > 2e5) continue;
      const content = readFileSync2(abs, "utf8");
      if (content.includes("\0")) continue;
      files.push(untrackedAsDiff(rel, content));
    } catch {
    }
  }
  return { description: `${base} (merge-base ${mergeBase.slice(0, 8)}) + uncommitted + untracked`, files };
}
var EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
async function collectRange(root, from, to) {
  const out = await git(root, ["diff", from, to, ...DIFF_FLAGS]);
  if (out === null) throw new GhostError("git-diff", `git diff ${from}..${to} failed.`, "Check that both commits exist locally (git fetch).");
  const label = from === EMPTY_TREE ? `all files at ${to.slice(0, 8)}` : `${from.slice(0, 8)}..${to.slice(0, 8)}`;
  return { description: label, files: parseUnifiedDiff(out) };
}
async function showFile(root, rev, path) {
  return git(root, ["show", `${rev}:${path}`]);
}
async function mergeBaseWith(root, rev, base) {
  try {
    const b = await resolveBase(root, base);
    return (await git(root, ["merge-base", rev, b]))?.trim() || null;
  } catch {
    return null;
  }
}
async function collectPrDiff(root, pr) {
  const view = await run("gh", ["pr", "view", String(pr), "--json", "number,title,author,url,state,baseRefName"], { cwd: root });
  if (view.code !== 0) {
    if (/no pull requests? found|Could not resolve/i.test(view.stderr)) {
      throw new GhostError("pr-not-found", `Pull request #${pr} was not found in this repository.`, "Check the number with `gh pr list`.");
    }
    if (/auth|login/i.test(view.stderr)) throw new GhostError("gh-auth", "GitHub CLI is not logged in.", "Run `gh auth login`.");
    throw new GhostError("gh-failed", `gh pr view failed: ${view.stderr.trim()}`);
  }
  const meta = JSON.parse(view.stdout);
  const diff = await run("gh", ["pr", "diff", String(pr), "--color", "never"], { cwd: root });
  if (diff.code !== 0) throw new GhostError("gh-failed", `gh pr diff failed: ${diff.stderr.trim()}`, "Very large PRs can exceed GitHub's diff limit; review locally with --base instead.");
  return {
    description: `PR #${meta.number} "${meta.title}" by @${meta.author?.login ?? "unknown"} (${meta.state.toLowerCase()}, into ${meta.baseRefName}) ${meta.url}`,
    files: parseUnifiedDiff(diff.stdout)
  };
}
function rulesForFile(path, rules) {
  return rules.filter((r) => r.status === "active" && matchAny(path, r.globs)).sort((a, b) => b.weight - a.weight);
}
var MAX_LINES_PER_FILE = 300;
var MAX_LINES_TOTAL = 2500;
function renderHunks(f, budget) {
  const out = [];
  let used = 0;
  for (const h of f.hunks) {
    out.push(h.header.replace(/^(@@[^@]*@@).*$/, "$1"));
    for (const l of h.lines) {
      if (used >= MAX_LINES_PER_FILE || budget.left <= 0) {
        out.push(`\u2026 (truncated; read the file for the rest)`);
        return out.join("\n");
      }
      const num = l.newLine !== void 0 ? String(l.newLine).padStart(5) : "     ";
      out.push(`${num} ${l.type}${l.text}`);
      used++;
      budget.left--;
    }
  }
  return out.join("\n");
}
function buildReviewContext(files, rulesFile, opts) {
  const reviewable = files.filter(
    (f) => !f.path.startsWith(".claude/ghost/") && f.status !== "deleted" && !f.binary && f.hunks.some((h) => h.lines.some((l) => l.type === "+"))
  );
  if (!reviewable.length) return "NO_CHANGES: nothing to review (no added or modified lines).";
  const perFile = reviewable.map((f) => ({ file: f, rules: rulesForFile(f.path, rulesFile.rules) }));
  const inScope = /* @__PURE__ */ new Map();
  for (const { rules } of perFile) for (const r of rules) if (!inScope.has(r.id)) inScope.set(r.id, { rule: r, label: `R${inScope.size + 1}` });
  const out = [
    "# ghost review context",
    "",
    `Diff: ${opts.description} \xB7 ${reviewable.length} changed files \xB7 ${perFile.filter((p) => p.rules.length).length} with matching rules \xB7 ${inScope.size} rules in scope`,
    ""
  ];
  if (!inScope.size) {
    out.push("NO_MATCHING_RULES: none of the learned rules apply to these files.", "", "Changed files:", ...reviewable.map((f) => `- ${f.path}`));
    return out.join("\n");
  }
  out.push("## Rules in scope", "");
  for (const { rule, label } of inScope.values()) {
    out.push(`### ${label} \`${rule.id}\`: ${rule.title}`);
    const prCount2 = new Set(rule.evidence.map((e) => e.pr)).size;
    const files2 = [...new Set((rule.codeEvidence ?? []).map((c) => c.path))];
    const seen = [
      rule.occurrences ? `${rule.occurrences} review comments in ${prCount2} PR${prCount2 === 1 ? "" : "s"} by ${reviewerList(rule)}` : "",
      files2.length ? `followed in ${files2.length} files of the code (e.g. ${files2.slice(0, 2).join(", ")})` : ""
    ].filter(Boolean);
    out.push(`${seen.join(" \xB7 ")} \xB7 applies to ${rule.globs.join(", ")}`);
    const check = describeCheck(rule);
    if (check) out.push(`Automatic check: ${check.replace(/\*\*/g, "")}`);
    out.push(rule.description);
    if (rule.code?.bad) out.push(`Avoid:
\`\`\`
${rule.code.bad}
\`\`\``);
    if (rule.code?.good) out.push(`Prefer:
\`\`\`
${rule.code.good}
\`\`\``);
    for (const ex of rule.examples.slice(0, 2)) out.push(`> "${ex.quote}" (@${ex.reviewer}, PR #${ex.pr} ${ex.url})`);
    out.push("");
  }
  if (opts.persona) out.push(...personaSection(opts.persona, rulesFile, opts.comments ?? []), "");
  out.push("## Changes", "");
  const budget = { left: MAX_LINES_TOTAL };
  for (const { file, rules } of perFile) {
    if (!rules.length) continue;
    const labels = rules.map((r) => inScope.get(r.id).label).join(", ");
    out.push(`### ${file.path} (${file.status}; rules: ${labels})`, "```diff", renderHunks(file, budget), "```", "");
  }
  const clean = perFile.filter((p) => !p.rules.length).map((p) => p.file.path);
  if (clean.length) out.push("## Changed files with no applicable rules", "", ...clean.map((p) => `- ${p}`), "");
  return out.join("\n");
}
function personaSection(login, rulesFile, comments) {
  const mine = comments.filter((c) => c.author.toLowerCase() === login.toLowerCase() && c.body.trim().length > 30).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 8);
  const theirRules = rulesFile.rules.filter((r) => r.status === "active" && r.reviewers.some((rv) => rv.login.toLowerCase() === login.toLowerCase()));
  if (!mine.length && !theirRules.length) {
    const known = /* @__PURE__ */ new Map();
    for (const r of rulesFile.rules) for (const rv of r.reviewers) known.set(rv.login, (known.get(rv.login) ?? 0) + rv.count);
    const top = [...known.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([l]) => l);
    throw new GhostError("unknown-reviewer", `No review history for @${login}.`, `Known reviewers: ${top.join(", ") || "(none)"}`);
  }
  const out = [`## Reviewer voice: @${login}`, "", `Rules @${login} enforces most: ${theirRules.slice(0, 5).map((r) => r.id).join(", ") || "(none)"}`, "", "Recent comments (for tone only):"];
  for (const c of mine) out.push(`> ${c.body.replace(/\s+/g, " ").slice(0, 280)}`);
  return out;
}

// src/version.ts
var VERSION = "0.4.0";

// src/enforce.ts
var ZERO = /^0+$/;
async function revExists(root, rev) {
  return (await run("git", ["cat-file", "-e", `${rev}^{commit}`], { cwd: root })).code === 0;
}
async function firstUnpushedParent(root, sha) {
  const remotes = await run("git", ["for-each-ref", "--count=1", "--format=%(refname)", "refs/remotes"], { cwd: root });
  if (remotes.code !== 0 || !remotes.stdout.trim()) return null;
  const list = await run("git", ["rev-list", "--topo-order", "--reverse", sha, "--not", "--remotes"], { cwd: root });
  if (list.code !== 0) return null;
  const oldest = list.stdout.split("\n")[0]?.trim();
  if (!oldest) return sha;
  const parent = await run("git", ["rev-parse", "--verify", "--quiet", `${oldest}^`], { cwd: root });
  return parent.code === 0 ? parent.stdout.trim() : EMPTY_TREE;
}
async function collectPush(root, stdin, base) {
  const files = /* @__PURE__ */ new Map();
  const parts = [];
  let to = null;
  for (const line of stdin.split(/\r?\n/)) {
    const [, localSha, , remoteSha] = line.trim().split(/\s+/);
    if (!localSha || ZERO.test(localSha)) continue;
    let from = remoteSha && !ZERO.test(remoteSha) && await revExists(root, remoteSha) ? remoteSha : null;
    from ??= await firstUnpushedParent(root, localSha);
    from ??= await mergeBaseWith(root, localSha, base);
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
async function runCheck(cwd, mode) {
  const top = await run("git", ["rev-parse", "--show-toplevel"], { cwd });
  if (top.code !== 0) throw new GhostError("not-a-repo", "Not inside a git repository.", "Run ghost-reviewer from your project folder.");
  const root = top.stdout.trim();
  const p = paths(root);
  const cfg = loadConfig(p);
  const rules = loadRules(p)?.rules ?? [];
  const enforceable = rules.filter((r) => r.status === "active" && r.check);
  const empty = (what) => ({ what, violations: [], summary: summarize([], 0, enforceable.length), failOn: cfg.failOn });
  if (!enforceable.length) return empty(mode.kind === "pre-push" ? "push" : mode.kind);
  let diff;
  let contentAt;
  if (mode.kind === "pre-push") {
    const push = await collectPush(root, mode.stdin, cfg.baseBranch);
    diff = push;
    contentAt = (path) => push.to ? showFile(root, push.to, path) : Promise.resolve(null);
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
        return readFileSync3(join3(root, path), "utf8");
      } catch {
        return null;
      }
    };
  }
  const violations = [];
  let checked = 0;
  for (const f of diff.files) {
    if (f.status === "deleted" || f.binary || f.path.startsWith(".claude/ghost/")) continue;
    if (!f.hunks.some((h) => h.lines.some((l) => l.type === "+"))) continue;
    checked++;
    if (!checksFor(f.path, enforceable).length) continue;
    const content = await contentAt(f.path) ?? void 0;
    violations.push(...checkChange(fromDiff(f, content), enforceable));
  }
  violations.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  return { what: diff.description, violations, summary: summarize(violations, checked, enforceable.length), failOn: cfg.failOn };
}
var HOOK_MARKER = "# ghost-reviewer pre-push hook";
var BUNDLE = "ghost-reviewer.mjs";
function prePushScript(version) {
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
async function hooksDir(root) {
  const r = await run("git", ["rev-parse", "--git-path", "hooks"], { cwd: root });
  if (r.code !== 0) throw new GhostError("not-a-repo", "Not inside a git repository.");
  return resolve(root, r.stdout.trim());
}
async function hookStatus(root) {
  const dir = await hooksDir(root);
  const script = join3(dir, "pre-push");
  const text = existsSync2(script) ? readFileSync3(script, "utf8") : "";
  const ours = text.includes(HOOK_MARKER);
  const version = ours ? text.match(/pre-push hook v([\w.-]+)/)?.[1] ?? null : null;
  return {
    dir,
    installed: ours && existsSync2(join3(dir, BUNDLE)),
    version,
    current: version === VERSION,
    chained: existsSync2(join3(dir, "pre-push.local")),
    foreign: Boolean(text) && !ours
  };
}
async function installHook(root, cliBundle, force = false) {
  const dir = await hooksDir(root);
  const script = join3(dir, "pre-push");
  const before = await hookStatus(root);
  if (before.foreign) {
    if (!force) {
      throw new GhostError(
        "hook-exists",
        `A pre-push hook already exists at ${script} (not ghost's).`,
        "Re-run with --force to keep it as pre-push.local and run it before ghost's check, or call `node .git/hooks/ghost-reviewer.mjs check --pre-push` from your hook manager."
      );
    }
    renameSync(script, join3(dir, "pre-push.local"));
  }
  copyFileSync(cliBundle, join3(dir, BUNDLE));
  writeFileSync2(script, prePushScript(VERSION), { encoding: "utf8" });
  chmodSync(script, 493);
  return hookStatus(root);
}
async function uninstallHook(root) {
  const dir = await hooksDir(root);
  const script = join3(dir, "pre-push");
  const status = await hookStatus(root);
  if (status.foreign || !existsSync2(script)) return { removed: false, restored: false };
  rmSync(script, { force: true });
  rmSync(join3(dir, BUNDLE), { force: true });
  let restored = false;
  if (status.chained) {
    renameSync(join3(dir, "pre-push.local"), script);
    restored = true;
  }
  return { removed: true, restored };
}

// src/doctor.ts
import { existsSync as existsSync3, readFileSync as readFileSync4 } from "node:fs";
import { dirname as dirname2, join as join4 } from "node:path";
import { fileURLToPath } from "node:url";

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
function isTruncated(pr) {
  return Boolean(
    pr.reviews.pageInfo?.hasNextPage || pr.reviewThreads.pageInfo?.hasNextPage || pr.reviewThreads.nodes.some((t) => t.comments.pageInfo?.hasNextPage)
  );
}
var FULL_REVIEWS_QUERY = `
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
var FULL_THREADS_QUERY = `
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
async function withRetry(fn) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (!(e instanceof RetryableError) || attempt > 5) throw e;
      const wait = e.rateLimited ? await secondsUntilGraphqlReset() ?? 60 * attempt : 2 ** attempt;
      if (wait > MAX_WAIT_S) throw new GhostError("rate-limit", "GitHub rate limit exhausted.", "Retry in an hour; progress is kept.");
      log(`retrying in ${wait}s...`);
      await sleep(wait * 1e3);
    }
  }
}
async function completePr(repo, pr) {
  const [owner, name] = repo.split("/");
  const reviews = [];
  let after = null;
  do {
    const page = await withRetry(() => graphqlOnce(FULL_REVIEWS_QUERY, { owner, name, number: pr.number, after }));
    const conn = page.data.repository.pullRequest.reviews;
    reviews.push(...conn.nodes);
    after = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor ?? null : null;
  } while (after);
  const threads = [];
  after = null;
  do {
    const page = await withRetry(() => graphqlOnce(FULL_THREADS_QUERY, { owner, name, number: pr.number, after }));
    const conn = page.data.repository.pullRequest.reviewThreads;
    threads.push(...conn.nodes);
    after = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor ?? null : null;
  } while (after);
  return { ...pr, reviews: { nodes: reviews }, reviewThreads: { nodes: threads } };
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

// src/doctor.ts
var ICON = { ok: "\u2705", warn: "\u26A0\uFE0F", fail: "\u274C" };
function renderDoctor(checks) {
  const fails = checks.filter((c) => c.status === "fail").length;
  const warns = checks.filter((c) => c.status === "warn").length;
  const lines = [
    "# ghost doctor",
    "",
    fails ? `**${fails} problem${fails === 1 ? "" : "s"}** must be fixed${warns ? `, ${warns} warning${warns === 1 ? "" : "s"}` : ""}.` : warns ? `Ready, with ${warns} warning${warns === 1 ? "" : "s"}.` : "**All good.** ghost-reviewer is fully operational.",
    "",
    "| | Check | Result |",
    "|---|---|---|",
    ...checks.map((c) => `| ${ICON[c.status]} | ${c.name} | ${c.detail.replace(/\|/g, "\\|")} |`)
  ];
  const fixes = checks.filter((c) => c.status !== "ok" && c.fix);
  if (fixes.length) {
    lines.push("", "## How to fix", "");
    for (const c of fixes) lines.push(`- **${c.name}:** ${c.fix}`);
  }
  return lines.join("\n") + "\n";
}
async function tool(cmd, args, cwd) {
  try {
    const r = await run(cmd, args, { cwd });
    return { ok: r.code === 0, out: r.stdout.trim(), err: r.stderr.trim() };
  } catch (e) {
    return { ok: false, out: "", err: e instanceof GhostError ? "not installed" : String(e) };
  }
}
function hookScript() {
  try {
    const here = dirname2(fileURLToPath(import.meta.url));
    const candidate = join4(here, "hook.mjs");
    return existsSync3(candidate) ? candidate : null;
  } catch {
    return null;
  }
}
async function timeHook(root, sample) {
  const script = hookScript();
  if (!script) return null;
  const input = JSON.stringify({ session_id: `doctor-${Date.now()}`, cwd: root, tool_name: "Edit", tool_input: { file_path: join4(root, sample) } });
  const times = [];
  for (let i = 0; i < 3; i++) {
    const t = process.hrtime.bigint();
    const r = await run(process.execPath, [script], { cwd: root, input: input.replace("doctor-", `doctor-${i}-`) });
    if (r.code !== 0) return null;
    times.push(Number(process.hrtime.bigint() - t) / 1e6);
  }
  return Math.min(...times);
}
var NOTE = " Only needed to learn from PR reviews; `/ghost:learn --from-code` works without it.";
async function runDoctor(cwd) {
  const checks = [];
  const major = Number(process.versions.node.split(".")[0]);
  checks.push(
    major >= 18 ? { name: "Node.js", status: "ok", detail: `v${process.versions.node}` } : { name: "Node.js", status: "fail", detail: `v${process.versions.node}`, fix: "Install Node.js 18 or newer from https://nodejs.org." }
  );
  const git2 = await tool("git", ["--version"]);
  checks.push(git2.ok ? { name: "git", status: "ok", detail: git2.out.replace(/^git version /, "") } : { name: "git", status: "fail", detail: "not found", fix: "Install git from https://git-scm.com." });
  const gh = await tool("gh", ["--version"]);
  checks.push(
    gh.ok ? { name: "GitHub CLI", status: "ok", detail: gh.out.split("\n")[0].replace(/^gh version /, "") } : { name: "GitHub CLI", status: "warn", detail: "not found", fix: `Install gh from https://cli.github.com, then run \`gh auth login\`.${NOTE}` }
  );
  if (gh.ok) {
    const auth = await tool("gh", ["auth", "status"]);
    const text = `${auth.out}
${auth.err}`;
    const account = text.match(/account (\S+)/)?.[1];
    checks.push(
      auth.ok ? { name: "GitHub login", status: "ok", detail: account ? `logged in as ${account}` : "logged in" } : { name: "GitHub login", status: "warn", detail: "not logged in", fix: `Run \`gh auth login\`.${NOTE}` }
    );
    if (auth.ok) {
      const rl = await tool("gh", ["api", "rate_limit", "--jq", '.resources.graphql | "\\(.remaining)/\\(.limit)"']);
      const [remaining] = rl.out.split("/").map(Number);
      checks.push(
        !rl.ok ? { name: "GitHub API", status: "warn", detail: "unreachable", fix: `Check your network or proxy; \`gh api rate_limit\` must work.${NOTE}` } : remaining < 200 ? { name: "GitHub API", status: "warn", detail: `GraphQL quota low: ${rl.out}`, fix: "Wait for the hourly reset before /ghost:learn." } : { name: "GitHub API", status: "ok", detail: `GraphQL quota ${rl.out}` }
      );
    }
  }
  const top = await tool("git", ["rev-parse", "--show-toplevel"], cwd);
  if (!top.ok) {
    checks.push({ name: "Repository", status: "fail", detail: "not inside a git repository", fix: "Open Claude Code in your project folder." });
    return checks;
  }
  const root = top.out;
  checks.push({ name: "Repository", status: "ok", detail: root });
  if (gh.ok) {
    try {
      const repo = await detectRepo(root);
      checks.push({ name: "GitHub remote", status: "ok", detail: repo.nameWithOwner });
    } catch (e) {
      checks.push({ name: "GitHub remote", status: "warn", detail: e instanceof Error ? e.message : String(e), fix: `${e instanceof GhostError && e.hint ? e.hint : ""}${NOTE}`.trim() });
    }
  }
  const p = paths(root);
  if (existsSync3(p.config)) {
    try {
      JSON.parse(readFileSync4(p.config, "utf8"));
      checks.push({ name: "config.json", status: "ok", detail: "valid" });
    } catch (e) {
      checks.push({ name: "config.json", status: "fail", detail: `invalid JSON: ${e.message}`, fix: `Fix or delete ${p.config}.` });
    }
  }
  let rules = null;
  if (!existsSync3(p.rulesJson)) {
    checks.push({ name: "Team rules", status: "warn", detail: "no rules learned yet", fix: "Run `/ghost:learn` (from PR reviews) or `/ghost:learn --from-code` (from the code itself)." });
  } else {
    try {
      rules = JSON.parse(readFileSync4(p.rulesJson, "utf8"));
      const active = rules.rules.filter((r) => r.status === "active").length;
      const candidates = rules.rules.filter((r) => r.status === "candidate").length;
      const ageDays = Math.floor((Date.now() - Date.parse(rules.generatedAt)) / 864e5);
      const detail = `${active} active, ${candidates} candidates, learned ${ageDays} day${ageDays === 1 ? "" : "s"} ago from ${rules.source.prsScanned} PRs`;
      if (active === 0) checks.push({ name: "Team rules", status: "warn", detail, fix: "No recurring rules yet: scan more history with `/ghost:learn --prs 500`, or learn from the code with `/ghost:learn --from-code`." });
      else if (ageDays > 60) checks.push({ name: "Team rules", status: "warn", detail, fix: "Rules are getting old: run `/ghost:learn` to add recent PRs." });
      else checks.push({ name: "Team rules", status: "ok", detail });
    } catch (e) {
      checks.push({ name: "Team rules", status: "fail", detail: `rules.json is invalid: ${e.message}`, fix: "Restore it from git or re-run `/ghost:learn --full`." });
    }
  }
  const pending = readJsonl(p.pending).length;
  if (pending) {
    checks.push({ name: "Learning queue", status: "warn", detail: `${pending} fetched comments not clustered yet`, fix: "A previous /ghost:learn was interrupted. Run `/ghost:learn` to finish it." });
  } else if (existsSync3(p.state)) {
    const state = JSON.parse(readFileSync4(p.state, "utf8"));
    checks.push({ name: "Learning queue", status: "ok", detail: `empty; last fetch ${state.fetchedAt?.slice(0, 10) ?? "never"}` });
  }
  if (!existsSync3(join4(p.dir, ".gitignore")) && existsSync3(p.cache)) {
    checks.push({ name: "Cache privacy", status: "warn", detail: ".claude/ghost/cache is not git-ignored", fix: 'Add "cache/" to .claude/ghost/.gitignore so raw comments are never committed.' });
  }
  if (rules && rules.rules.length) {
    const live = rules.rules.filter((r) => r.status === "active" && r.check);
    const blocking = live.filter((r) => r.check.severity === "error").length;
    checks.push(
      live.length ? { name: "Automatic checks", status: "ok", detail: `${blocking} enforced, ${live.length - blocking} advisory` } : { name: "Automatic checks", status: "warn", detail: "no rule has a machine check yet", fix: "Run `/ghost:learn --from-code`: Claude proposes regex checks, ghost measures them against your code." }
    );
    try {
      const hook = await hookStatus(root);
      if (!hook.installed) {
        checks.push({ name: "Push protection", status: blocking ? "warn" : "ok", detail: "pre-push hook not installed", fix: blocking ? "Run `/ghost:enforce install` so pushes are checked." : void 0 });
      } else if (!hook.current) {
        checks.push({ name: "Push protection", status: "warn", detail: `pre-push hook v${hook.version ?? "?"} (plugin is v${VERSION})`, fix: "Run `/ghost:enforce install` again to upgrade it." });
      } else {
        checks.push({ name: "Push protection", status: "ok", detail: `pre-push hook v${hook.version}${hook.chained ? " (+ your previous hook)" : ""}` });
      }
    } catch {
    }
    const active = rules.rules.find((r) => r.status === "active");
    const sample = active?.evidence.find((e) => e.path)?.path ?? active?.codeEvidence?.[0]?.path ?? "src/index.ts";
    const ms = await timeHook(root, sample);
    if (ms === null) checks.push({ name: "Edit hook", status: "warn", detail: "could not run dist/hook.mjs", fix: "Reinstall the plugin: `/plugin install ghost@ghost-reviewer`." });
    else checks.push({ name: "Edit hook", status: ms < 200 ? "ok" : "warn", detail: `${Math.round(ms)} ms per edit (incl. Node startup)`, fix: ms < 200 ? void 0 : "Large rules.json? Mute rarely useful rules with `/ghost:rules mute <id>`." });
  }
  return checks;
}

// src/learn.ts
import { existsSync as existsSync4, readdirSync, rmSync as rmSync2, mkdirSync as mkdirSync2 } from "node:fs";
import { tmpdir } from "node:os";
import { join as join5 } from "node:path";
async function runFetch(args) {
  await ensureGh();
  const root = await gitRoot(args.cwd);
  const repo = await detectRepo(root, args.repo);
  const p = paths(root);
  const cfg = loadConfig(p);
  const existingRules = loadRules(p);
  if (!existsSync4(join5(p.dir, ".gitignore"))) writeText(join5(p.dir, ".gitignore"), "cache/\n");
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
  const clustersDir = join5(tmpdir(), "ghost-reviewer", repo.nameWithOwner.replace(/[^A-Za-z0-9_.-]/g, "_"), "clusters");
  rmSync2(clustersDir, { recursive: true, force: true });
  mkdirSync2(clustersDir, { recursive: true });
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
  const dirOf2 = (c) => (c.path ?? "~").split("/").slice(0, 2).join("/");
  const sorted = [...comments].sort((a, b) => {
    const da = dirOf2(a);
    const db = dirOf2(b);
    return da === db ? a.pr - b.pr || a.id.localeCompare(b.id) : da.localeCompare(db);
  });
  const out = [];
  for (let i = 0; i < sorted.length; i += size) out.push(sorted.slice(i, i + size));
  return out;
}
function writeBatches(p, pending, size) {
  rmSync2(p.batches, { recursive: true, force: true });
  mkdirSync2(p.batches, { recursive: true });
  const batches = buildBatches(pending, Math.max(10, size));
  const files = [];
  batches.forEach((batch, i) => {
    const file = join5(p.batches, `${String(i + 1).padStart(3, "0")}.md`);
    const header = `# ghost-reviewer batch ${i + 1}/${batches.length} (${batch.length} comments)
# Format: [comment-id] PR#number @reviewer path, then the comment, then "|" lines of the code it was left on.

`;
    writeText(file, header + batch.map(formatComment).join("\n\n") + "\n");
    files.push(file);
  });
  return files;
}
function listBatches(p) {
  try {
    return readdirSync(p.batches).filter((f) => f.endsWith(".md")).sort().map((f) => join5(p.batches, f));
  } catch {
    return [];
  }
}

// src/scan.ts
import { mkdirSync as mkdirSync3, readdirSync as readdirSync2, readFileSync as readFileSync5, rmSync as rmSync3, statSync as statSync2 } from "node:fs";
import { tmpdir as tmpdir2 } from "node:os";
import { basename, join as join6 } from "node:path";
var SOURCE_EXT = new Set(
  "ts tsx mts cts js jsx mjs cjs vue svelte astro py pyi go rs rb java kt kts scala groovy cs fs vb php swift m mm c h cc cpp cxx hpp hh dart ex exs erl hs clj lua pl r jl sql sh bash zsh ps1 psm1 tf hcl proto graphql gql css scss less sass html cshtml razor yml yaml toml gradle".split(" ")
);
var SPECIAL_NAMES = /* @__PURE__ */ new Set(["Dockerfile", "Makefile", "Rakefile", "Gemfile", "Jenkinsfile", "Justfile"]);
var ALWAYS_SKIP = [
  "**/node_modules/**",
  "**/vendor/**",
  "**/third_party/**",
  "**/dist/**",
  "**/build/**",
  "**/out/**",
  "**/target/**",
  "**/.next/**",
  "**/coverage/**",
  "**/__snapshots__/**",
  "**/*.min.*",
  "**/*.map",
  "**/*.snap",
  "**/*.lock",
  "**/package-lock.json",
  "**/pnpm-lock.yaml",
  "**/*.pb.go",
  "**/*_pb2.py",
  "**/*.generated.*",
  "**/*.g.dart",
  "**/*.d.ts",
  ".claude/**",
  ".github/**"
];
var MAX_FILE_BYTES = 3e5;
var MAX_LINE_CHARS = 200;
function isSourcePath(path, exclude = []) {
  const p = normalizePath(path);
  const name = basename(p);
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  if (!SOURCE_EXT.has(ext) && !SPECIAL_NAMES.has(name)) return false;
  return !matchAny(p, ALWAYS_SKIP) && !matchAny(p, exclude);
}
function looksGenerated(text) {
  const head = text.split("\n", 8).join("\n");
  if (/@generated|do not edit|auto-?generated|generated by|code generator/i.test(head)) return true;
  const lines = text.split("\n");
  const long = lines.filter((l) => l.length > 500).length;
  return long / lines.length > 0.1 || text.length / lines.length > 400;
}
function fnv(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}
function groupOf(path) {
  const segs = normalizePath(path).split("/");
  const name = segs.pop() ?? "";
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : name;
  return `${segs.slice(0, 2).join("/")}|${ext}`;
}
function sampleFiles(files, max) {
  if (files.length <= max) return [...files].sort();
  const groups = /* @__PURE__ */ new Map();
  for (const f of files) {
    const g = groupOf(f);
    const list = groups.get(g) ?? [];
    list.push(f);
    groups.set(g, list);
  }
  const queues = [...groups.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])).map(([, list]) => list.sort((a, b) => fnv(a) - fnv(b) || a.localeCompare(b)));
  const out = [];
  for (let round = 0; out.length < max; round++) {
    let took = false;
    for (const q of queues) {
      if (round < q.length && out.length < max) {
        out.push(q[round]);
        took = true;
      }
    }
    if (!took) break;
  }
  return out.sort();
}
function formatFile(id, path, text, maxLines) {
  const all = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
  const shown = all.slice(0, maxLines);
  const width = String(shown.length).length;
  const body = shown.map((l, i) => {
    const line = l.length > MAX_LINE_CHARS ? l.slice(0, MAX_LINE_CHARS) + "\u2026" : l;
    return `${String(i + 1).padStart(width)}| ${line}`;
  });
  const range = all.length > shown.length ? `, showing 1-${shown.length}` : "";
  return { block: [`=== [${id}] ${path} (${all.length} lines${range})`, ...body].join("\n"), lines: all.length };
}
async function listSourceFiles(root, exclude) {
  const ls = await run("git", ["ls-files", "-z"], { cwd: root });
  if (ls.code !== 0) return [];
  return ls.stdout.split("\0").filter(Boolean).map(normalizePath).filter((f) => isSourcePath(f, exclude));
}
function makeMeasurer(root, files, max = 1500) {
  const contents = /* @__PURE__ */ new Map();
  const read = (path) => {
    if (!contents.has(path)) {
      let text = null;
      try {
        const abs = join6(root, path);
        if ((statSafe(abs)?.size ?? 0) <= MAX_FILE_BYTES) {
          text = readFileSync5(abs, "utf8");
          if (text.includes("\0") || looksGenerated(text)) text = null;
        }
      } catch {
        text = null;
      }
      contents.set(path, text);
    }
    return contents.get(path);
  };
  return (globs, check) => {
    const matching = sampleFiles(files.filter((f) => matchAny(f, globs)), max);
    const texts = matching.map(read).filter((t) => t !== null).map((content) => ({ content }));
    return measureCheck(check, texts);
  };
}
async function runScan(args) {
  const root = await gitRoot(args.cwd);
  const p = paths(root);
  const cfg = loadConfig(p);
  if (!statSafe(join6(p.dir, ".gitignore"))) writeText(join6(p.dir, ".gitignore"), "cache/\n");
  const ls = await run("git", ["ls-files", "-z"], { cwd: root });
  if (ls.code !== 0) throw new GhostError("git-ls-files", "Could not list the repository's files.", ls.stderr.trim());
  const tracked = ls.stdout.split("\0").filter(Boolean).map(normalizePath);
  const only = (args.only ?? []).map(normalizePath);
  const eligible = tracked.filter((f) => isSourcePath(f, cfg.exclude) && (!only.length || matchAny(f, only)));
  if (!eligible.length) {
    throw new GhostError(
      "no-source",
      "No hand-written source files found to learn from.",
      only.length ? `Nothing matched ${only.join(", ")}.` : "ghost scan reads files tracked by git; commit your code first."
    );
  }
  const max = args.maxFiles ?? cfg.scanMaxFiles;
  log(`reading up to ${Math.min(max, eligible.length)} of ${eligible.length} source files...`);
  const candidates = sampleFiles(eligible, Math.ceil(max * 1.2));
  const picked = [];
  let skippedGenerated = 0;
  for (const path of candidates) {
    if (picked.length >= max) break;
    const abs = join6(root, path);
    const size = statSafe(abs)?.size ?? 0;
    if (!size || size > MAX_FILE_BYTES) continue;
    let text;
    try {
      text = readFileSync5(abs, "utf8");
    } catch {
      continue;
    }
    if (text.includes("\0")) continue;
    if (looksGenerated(text)) {
      skippedGenerated++;
      continue;
    }
    picked.push({ path, text });
  }
  if (!picked.length) {
    throw new GhostError("no-source", "Every candidate file looked generated or unreadable.", "Point ghost scan at your own code with --only 'src/**'.");
  }
  const state = writeScanBatches(p, picked, cfg);
  const languages = {};
  for (const f of state.files) {
    const ext = groupOf(f.path).split("|")[1];
    languages[ext] = (languages[ext] ?? 0) + 1;
  }
  const clustersDir = join6(tmpdir2(), "ghost-reviewer", root.replace(/[^A-Za-z0-9_.-]/g, "_").slice(-80), "code-clusters");
  rmSync3(clustersDir, { recursive: true, force: true });
  mkdirSync3(clustersDir, { recursive: true });
  return {
    clustersDir,
    root,
    filesTracked: tracked.length,
    filesEligible: eligible.length,
    filesScanned: state.files.length,
    skippedGenerated,
    languages: Object.fromEntries(Object.entries(languages).sort((a, b) => b[1] - a[1])),
    sampled: eligible.length > state.files.length,
    batches: listCodeBatches(p),
    existingRules: loadRules(p)?.rules.length ?? 0
  };
}
function packBatches(blocks, budget) {
  const batches = [];
  let current = [];
  let size = 0;
  for (const b of blocks) {
    if (current.length && size + b.shown > budget) {
      batches.push(current);
      current = [];
      size = 0;
    }
    current.push(b.block);
    size += b.shown;
  }
  if (current.length) batches.push(current);
  return batches;
}
function writeScanBatches(p, files, cfg) {
  rmSync3(p.codeBatches, { recursive: true, force: true });
  mkdirSync3(p.codeBatches, { recursive: true });
  const state = { scannedAt: (/* @__PURE__ */ new Date()).toISOString(), files: [] };
  const blocks = files.map((f, i) => {
    const id = `f_${String(i + 1).padStart(3, "0")}`;
    const { block, lines } = formatFile(id, f.path, f.text, cfg.scanLinesPerFile);
    state.files.push({ id, path: f.path, lines });
    return { block, shown: Math.min(lines, cfg.scanLinesPerFile) };
  });
  const batches = packBatches(blocks, cfg.scanBatchLines);
  batches.forEach((batch, i) => {
    const header = `# ghost-reviewer code batch ${i + 1}/${batches.length} (${batch.length} files)
# Format: "=== [file-id] path (N lines)", then numbered lines. Cite evidence as "path:line".

`;
    writeText(join6(p.codeBatches, `${String(i + 1).padStart(3, "0")}.md`), header + batch.join("\n\n") + "\n");
  });
  writeJson(p.codeFiles, state);
  return state;
}
function listCodeBatches(p) {
  try {
    return readdirSync2(p.codeBatches).filter((f) => f.endsWith(".md")).sort().map((f) => join6(p.codeBatches, f));
  } catch {
    return [];
  }
}
function statSafe(file) {
  try {
    return statSync2(file);
  } catch {
    return null;
  }
}
function readSnippet(root, path, line) {
  try {
    const text = readFileSync5(join6(root, path), "utf8").replace(/\r\n?/g, "\n");
    const l = text.split("\n")[line - 1]?.trim();
    if (!l) return void 0;
    return l.length > 160 ? l.slice(0, 160) + "\u2026" : l;
  } catch {
    return void 0;
  }
}

// src/stats.ts
var BLOCKS = ["", "\u258F", "\u258E", "\u258D", "\u258C", "\u258B", "\u258A", "\u2589"];
function bar(value, max, width = 12) {
  if (max <= 0 || value <= 0) return "";
  const eighths = Math.max(1, Math.round(value / max * width * 8));
  return "\u2588".repeat(Math.floor(eighths / 8)) + BLOCKS[eighths % 8];
}
var SPARKS = "\u2581\u2582\u2583\u2584\u2585\u2586\u2587\u2588";
function sparkline(values) {
  const max = Math.max(...values, 0);
  if (max === 0) return values.map(() => SPARKS[0]).join("");
  return values.map((v) => SPARKS[Math.min(7, Math.round(v / max * 7))]).join("");
}
function pct(n, d) {
  return d ? `${Math.round(n / d * 100)}%` : "0%";
}
function month(date) {
  return date.slice(0, 7);
}
function monthsBetween(first, last) {
  const out = [];
  let [y, m] = first.split("-").map(Number);
  const [ly, lm] = last.split("-").map(Number);
  while (y < ly || y === ly && m <= lm) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m++;
    if (m === 13) {
      m = 1;
      y++;
    }
  }
  return out;
}
function activityBuckets(sortedDates) {
  const months = monthsBetween(month(sortedDates[0]), month(sortedDates[sortedDates.length - 1]));
  let unit = "month";
  let keyOf = (m) => m;
  if (months.length > 48) {
    unit = "year";
    keyOf = (m) => m.slice(0, 4);
  } else if (months.length > 18) {
    unit = "quarter";
    keyOf = (m) => `${m.slice(0, 4)}-Q${Math.ceil(Number(m.slice(5, 7)) / 3)}`;
  }
  const buckets = [...new Set(months.map(keyOf))];
  const tally = new Map(buckets.map((b) => [b, 0]));
  for (const d of sortedDates) {
    const k = keyOf(month(d));
    tally.set(k, (tally.get(k) ?? 0) + 1);
  }
  return { unit, buckets, counts: buckets.map((b) => tally.get(b)) };
}
function trendOf(rule, allDates) {
  if (allDates.length < 4 || rule.evidence.length < 2) return "steady";
  const sorted = [...allDates].sort();
  const mid = sorted[Math.floor(sorted.length / 2)];
  const firstTotal = sorted.filter((d) => d < mid).length || 1;
  const secondTotal = sorted.length - firstTotal || 1;
  const first = rule.evidence.filter((e) => e.date < mid).length;
  const second = rule.evidence.length - first;
  if (first === 0) return second >= 2 ? "new" : "steady";
  const ratio = second / secondTotal / (first / firstTotal);
  if (ratio >= 1.5) return "rising";
  if (ratio <= 0.6) return "fading";
  return "steady";
}
var TREND_ICON = { new: "\u{1F195} new", rising: "\u2197 rising", steady: "\u2192 steady", fading: "\u2198 fading" };
function prCount(rule) {
  return new Set(rule.evidence.map((e) => e.pr)).size;
}
function dirOf(path) {
  const segs = path.split("/");
  return segs.length <= 1 ? "(repo root)" : segs.slice(0, Math.min(2, segs.length - 1)).join("/") + "/";
}
function codeSection(rules, filesScanned, top) {
  const conventions = rules.filter((r) => r.status === "active" && codeFileCount(r) > 0).sort((a, b) => codeFileCount(b) - codeFileCount(a) || b.weight - a.weight).slice(0, top);
  if (!conventions.length) return [];
  const max = codeFileCount(conventions[0]);
  const out = [
    "## \u{1F9EC} How the code is written",
    "",
    `Conventions the codebase already follows${filesScanned ? ` (from ${filesScanned} source files read by \`ghost scan\`)` : ""}. Claude follows them in every edit.`,
    "",
    "| # | Convention | Files | Example |",
    "|--:|---|---|---|"
  ];
  conventions.forEach((r, i) => {
    const n = codeFileCount(r);
    const ex = r.codeEvidence?.find((c) => c.snippet) ?? r.codeEvidence?.[0];
    const where = ex ? `\`${ex.path}:${ex.line}\`` : "\u2013";
    out.push(`| ${i + 1} | **${r.title}**<br><sub>\`${r.globs.join("`, `")}\`</sub> | \`${bar(n, max)}\` ${n} | ${where} |`);
  });
  out.push("");
  return out;
}
function renderStats(input) {
  const top = input.top ?? 10;
  const active = input.rules.rules.filter((r) => r.status === "active" && r.evidence.length > 0);
  const footer = `<sub>Generated by [ghost-reviewer](https://github.com/Richie11747/ghost-reviewer) on ${input.rules.generatedAt.slice(0, 10)}. Rules: \`.claude/ghost/rules.md\`.</sub>`;
  const code = codeSection(input.rules.rules, input.rules.source.filesScanned, top);
  const evidence = active.flatMap((r) => r.evidence.map((e) => ({ ...e, rule: r })));
  const comments = input.comments.length ? input.comments : null;
  const datedItems = comments ? comments.map((c) => ({ date: c.createdAt.slice(0, 10), author: c.author, path: c.path })) : evidence.map((e) => ({ date: e.date, author: e.reviewer, path: e.path }));
  const allDates = datedItems.map((d) => d.date).filter(Boolean).sort();
  const dropped = Object.values(input.state?.dropped ?? {}).reduce((a, b) => a + b, 0);
  const kept = comments?.length ?? input.rules.source.commentsKept;
  const prs = input.state?.processedPrs.length ?? input.rules.source.prsScanned;
  const reviewers = new Set(datedItems.map((d) => d.author));
  const out = [
    `# \u{1F47B} What ${input.rules.repo} reviewers keep saying`,
    "",
    `> **${prs}** merged PRs \xB7 **${kept}** human review comments from **${reviewers.size}** reviewers` + (dropped ? ` (${dropped} more filtered as noise: LGTMs, bots, author replies)` : "") + ` \xB7 **${active.length}** recurring team rule${active.length === 1 ? "" : "s"}` + (allDates.length ? ` \xB7 ${allDates[0]} \u2192 ${allDates[allDates.length - 1]}` : ""),
    ""
  ];
  if (!active.length) {
    if (code.length && !prs && !kept) {
      return [`# \u{1F47B} How ${input.rules.repo} writes code`, "", "> No PR review history learned yet: these rules come from the code itself.", "", ...code, "---", "", footer].join("\n") + "\n";
    }
    if (code.length) {
      out.push("No recurring review themes yet (scan more PRs with `/ghost:learn --prs 500`).", "", ...code, "---", "", footer);
    } else {
      out.push("No recurring rules yet. Run `/ghost:learn` (or scan more PRs with `--prs 500`), or `/ghost:learn --from-code` to learn from the code itself.");
    }
    return out.join("\n") + "\n";
  }
  const themes = active.slice().sort((a, b) => b.occurrences - a.occurrences || b.weight - a.weight).slice(0, top);
  const maxOcc = themes[0].occurrences;
  const covered = new Set(evidence.map((e) => e.id)).size;
  out.push(
    themes.length === 1 ? "## \u{1F51D} What reviewers ask for most" : `## \u{1F51D} Top ${themes.length} things reviewers ask for`,
    "",
    `${themes.length === 1 ? "This theme accounts" : `These ${themes.length} themes account`} for ${pct(themes.reduce((a, r) => a + r.occurrences, 0), kept)} of all review comments` + (covered ? ` (all ${active.length} rules: ${pct(covered, kept)}).` : "."),
    "",
    "| # | Theme | Mentions | PRs | Raised by | Trend |",
    "|--:|---|---|--:|---|---|"
  );
  themes.forEach((r, i) => {
    const by = r.reviewers.slice(0, 2).map((rv) => `@${rv.login} ${rv.count}`).join(", ") + (r.reviewers.length > 2 ? ` +${r.reviewers.length - 2}` : "");
    out.push(`| ${i + 1} | **${r.title}**<br><sub>\`${r.globs.join("`, `")}\`</sub> | \`${bar(r.occurrences, maxOcc)}\` ${r.occurrences} | ${prCount(r)} | ${by} | ${TREND_ICON[trendOf(r, allDates)]} |`);
  });
  out.push("");
  const totalsByReviewer = /* @__PURE__ */ new Map();
  for (const d of datedItems) totalsByReviewer.set(d.author, (totalsByReviewer.get(d.author) ?? 0) + 1);
  const ruleTotals = new Map(active.map((r) => [r.id, r.occurrences]));
  const evidenceTotal = evidence.length || 1;
  const topReviewers = [...totalsByReviewer.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8);
  out.push("## \u{1F9D1}\u200D\u2696\uFE0F Who cares about what", "", "| Reviewer | Comments | Most often asks for | Signature theme |", "|---|--:|---|---|");
  for (const [login, total] of topReviewers) {
    const mine = evidence.filter((e) => e.reviewer === login);
    const perRule = /* @__PURE__ */ new Map();
    for (const e of mine) perRule.set(e.rule.id, (perRule.get(e.rule.id) ?? 0) + 1);
    const ranked = [...perRule.entries()].sort((a, b) => b[1] - a[1]);
    const titleOf = (id) => active.find((r) => r.id === id).title;
    const focus = ranked.slice(0, 2).map(([id, n]) => `${titleOf(id)} (${n})`).join("; ") || "\u2013";
    let signature = "\u2013";
    if (mine.length >= 3) {
      let best = null;
      for (const [id, n] of perRule) {
        if (n < 2) continue;
        const lift = n / mine.length / (ruleTotals.get(id) / evidenceTotal);
        if (!best || lift > best.lift) best = { id, lift };
      }
      if (best && best.lift >= 1.5) signature = `${titleOf(best.id)} (${best.lift.toFixed(1)}\xD7 team avg)`;
    }
    out.push(`| @${login} | ${total} | ${focus} | ${signature} |`);
  }
  out.push("");
  if (allDates.length) {
    const { unit, buckets, counts } = activityBuckets(allDates);
    const maxCount = Math.max(...counts);
    const width = Math.max(...buckets.map((b) => b.length));
    out.push(
      `## \u{1F4C8} Review comments per ${unit}`,
      "",
      "```",
      ...buckets.map((b, i) => `${b.padEnd(width)}  ${bar(counts[i], maxCount, 30).padEnd(31)} ${counts[i]}`),
      "```",
      "",
      `Trend: \`${sparkline(counts)}\``,
      ""
    );
    const trends = active.map((r) => ({ r, t: trendOf(r, allDates) }));
    const rising = trends.filter((x) => x.t === "rising" || x.t === "new").slice(0, 3);
    const fading = trends.filter((x) => x.t === "fading").slice(0, 3);
    if (rising.length) out.push(`**Heating up:** ${rising.map((x) => x.r.title).join(" \xB7 ")}`, "");
    if (fading.length) out.push(`**Cooling down** (fewer reminders needed lately): ${fading.map((x) => x.r.title).join(" \xB7 ")}`, "");
  }
  const withPath = datedItems.filter((d) => d.path);
  if (withPath.length) {
    const byDir = /* @__PURE__ */ new Map();
    for (const d of withPath) byDir.set(dirOf(d.path), (byDir.get(dirOf(d.path)) ?? 0) + 1);
    const dirs = [...byDir.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
    out.push("## \u{1F525} Hotspots", "", "| Where | Review comments | Most common theme |", "|---|--:|---|");
    for (const [dir, n] of dirs) {
      const themeCounts = /* @__PURE__ */ new Map();
      for (const e of evidence) if (e.path && dirOf(e.path) === dir) themeCounts.set(e.rule.title, (themeCounts.get(e.rule.title) ?? 0) + 1);
      const theme = [...themeCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "\u2013";
      out.push(`| \`${dir}\` | ${n} | ${theme} |`);
    }
    out.push("");
  }
  const quotes = themes.slice(0, 3).flatMap((r) => r.examples.slice(0, 1).map((ex) => ({ r, ex })));
  if (quotes.length) {
    out.push("## \u{1F4AC} Straight from the reviews", "");
    for (const { r, ex } of quotes) out.push(`> "${ex.quote}"<br>\u2014 @${ex.reviewer} in [#${ex.pr}](${ex.url}) \xB7 _${r.title}_`, "");
  }
  out.push(...code, "---", "", footer);
  return out.join("\n") + "\n";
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
var HELP = `ghost \u2014 learn your team's review rules from GitHub PR history and from the code itself

Usage: ghost-reviewer <command> [options]

Commands:
  fetch [--prs N] [--full] [--repo owner/name]
        Download review comments of merged PRs, filter noise, write batches for clustering.
  scan [--max-files N] [--only <glob>]
        Read a stratified sample of the repo's hand-written source files into batches, so Claude can
        learn the conventions the code already follows (no network).
  merge <clusters.json> [--batch <batch.md>]
        Merge Claude's clustering output into rules.json / rules.md (idempotent, no duplicates).
        Proposed checks are validated and measured against the repo's existing code.

Enforcement (deterministic, no network, no AI):
  check [--base <branch> | --staged | --range <from>..<to> | --pre-push] [--format text|json|github]
        [--fail-on error|warning|never]
        Check what a change adds against the rules' checks. Exit 1 on violations, 2 if it can't run.
  install-hook [--force] | uninstall-hook | hook-status
        Git pre-push hook that runs \`check\` on every push (skip once with git push --no-verify).
  measure
        Re-measure every check against the current code and update which ones are enforced.
  enforce <rule-id> | advise <rule-id>
        Pin a rule's check to error (blocks) or warning (reports only).
  diff [--base <branch> | --staged | --pr <number>] [--as <reviewer>]
        Print the diff (local changes, or a GitHub PR) plus the learned rules that apply to it.
  doctor
        Check Node, git, gh login, GitHub remote and quota, rules, and edit-hook speed.
  stats [--top N] [--out file.md]
        Shareable markdown overview: top themes, who asks for what, trends, hotspots.
  rules [--index]
        Print rules.md, or a compact index of existing rules.
  render
        Re-render rules.md from rules.json (after manual edits).
  mute <rule-id> | unmute <rule-id>
        Silence a rule without deleting it (survives re-learning).
`;
async function repoPaths() {
  return paths(await gitRoot(process.cwd()));
}
function saveRules(p, file) {
  writeJson(p.rulesJson, file);
  writeText(p.rulesMd, renderRulesMd(file));
}
var commands = {
  async merge(args) {
    const file = args._[0];
    if (!file) throw new GhostError("usage", "Usage: ghost merge <clusters.json> [--batch <batch.md>]");
    const p = await repoPaths();
    const cfg = loadConfig(p);
    let raw;
    try {
      raw = JSON.parse(readFileSync6(file, "utf8"));
    } catch (e) {
      throw new GhostError("bad-clusters", `Cannot read ${file}: ${e.message}`, "Write valid JSON and retry.");
    }
    const clusters = validateClusterFile(raw, file);
    const comments = new Map(loadComments(p).map((c) => [c.id, c]));
    const state = loadState(p, "");
    const scan = readJson(p.codeFiles, null);
    const root = dirname3(dirname3(p.dir));
    const current = loadRules(p) ?? emptyRules(state.repo || basename2(root));
    const measure = clusters.ops.some((o) => o.check) ? makeMeasurer(root, await listSourceFiles(root, cfg.exclude)) : void 0;
    const { file: next, report } = applyOps(current, clusters.ops, {
      comments,
      now: /* @__PURE__ */ new Date(),
      minOccurrences: cfg.minOccurrences,
      minCodeFiles: cfg.minCodeFiles,
      codeFiles: new Map((scan?.files ?? []).map((f) => [f.path, f.lines])),
      snippet: (path, line) => readSnippet(root, path, line),
      measure,
      enforceThreshold: cfg.enforceThreshold
    });
    next.repo = state.repo || next.repo;
    next.source = {
      prsScanned: state.processedPrs.length,
      commentsKept: comments.size,
      lastMergedAt: state.lastMergedAt,
      ...scan || current.source.filesScanned ? { filesScanned: scan?.files.length ?? current.source.filesScanned } : {}
    };
    saveRules(p, next);
    const batch = strFlag(args.flags, "batch");
    const consumed = new Set(batch && existsSync5(batch) ? batchCommentIds(readFileSync6(batch, "utf8")) : clusters.ops.flatMap((o) => o.commentIds ?? []));
    const pending = readJsonl(p.pending).filter((c) => !consumed.has(c.id));
    writeJsonl(p.pending, pending);
    if (batch && existsSync5(batch)) rmSync4(batch);
    process.stdout.write(
      JSON.stringify(
        {
          ...report,
          rules: { active: next.rules.filter((r) => r.status === "active").length, candidates: next.rules.filter((r) => r.status === "candidate").length },
          pendingComments: pending.length,
          remainingBatches: listBatches(p).length,
          remainingCodeBatches: listCodeBatches(p).length
        },
        null,
        2
      ) + "\n"
    );
  },
  async diff(args) {
    const root = await gitRoot(process.cwd());
    const p = paths(root);
    const rulesFile = requireRules(p);
    const cfg = loadConfig(p);
    const pr = intFlag(args.flags, "pr");
    const collected = pr ? await collectPrDiff(root, pr) : await collectDiff(root, { staged: args.flags.staged === true, base: strFlag(args.flags, "base") ?? cfg.baseBranch });
    const persona = strFlag(args.flags, "as")?.replace(/^@/, "");
    process.stdout.write(
      buildReviewContext(collected.files, rulesFile, {
        description: collected.description,
        persona,
        comments: persona ? loadComments(p) : void 0
      }) + "\n"
    );
  },
  async doctor() {
    const checks = await runDoctor(process.cwd());
    process.stdout.write(renderDoctor(checks));
    if (checks.some((c) => c.status === "fail")) process.exitCode = 1;
  },
  async stats(args) {
    const p = await repoPaths();
    const rulesFile = requireRules(p);
    const state = existsSync5(p.state) ? loadState(p, rulesFile.repo) : null;
    const md = renderStats({ rules: rulesFile, comments: loadComments(p), state, top: intFlag(args.flags, "top") });
    const out = strFlag(args.flags, "out") ?? p.statsMd;
    writeText(out, md);
    process.stdout.write(md);
    process.stderr.write(`ghost: wrote ${out}
`);
  },
  async rules(args) {
    const p = await repoPaths();
    const file = loadRules(p);
    if (args.flags.index) {
      process.stdout.write(rulesIndex(file) + "\n");
      return;
    }
    if (!file) throw new GhostError("no-rules", "No rules yet.", "Run /ghost:learn first.");
    process.stdout.write(renderRulesMd(file));
  },
  async render() {
    const p = await repoPaths();
    const file = requireRules(p);
    saveRules(p, file);
    process.stdout.write(`wrote ${p.rulesMd}
`);
  },
  async mute(args) {
    await setStatus(args, "muted");
  },
  async unmute(args) {
    await setStatus(args, "active");
  },
  async scan(args) {
    const only = strFlag(args.flags, "only");
    const summary = await runScan({
      cwd: process.cwd(),
      maxFiles: intFlag(args.flags, "max-files"),
      only: only ? only.split(",").map((g) => g.trim()).filter(Boolean) : void 0
    });
    process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
  },
  async check(args) {
    const range = strFlag(args.flags, "range");
    let mode;
    if (args.flags["pre-push"]) {
      let stdin = "";
      try {
        stdin = readFileSync6(0, "utf8");
      } catch {
        stdin = "";
      }
      mode = { kind: "pre-push", stdin };
    } else if (range) {
      const m = range.match(/^(.+?)\.\.\.?(.+)$/);
      if (!m) throw new GhostError("bad-flag", `--range must look like <from>..<to>, got "${range}".`);
      mode = { kind: "range", from: m[1], to: m[2] };
    } else if (args.flags.staged) mode = { kind: "staged" };
    else mode = { kind: "working", base: strFlag(args.flags, "base") ?? null };
    const result = await runCheck(process.cwd(), mode);
    const format = strFlag(args.flags, "format") ?? (process.env.GITHUB_ACTIONS === "true" && mode.kind !== "pre-push" ? "github" : "text");
    const failOn = strFlag(args.flags, "fail-on") ?? result.failOn;
    if (!["error", "warning", "never"].includes(failOn)) throw new GhostError("bad-flag", `--fail-on must be error, warning or never.`);
    const { violations, summary, what } = result;
    const text = format === "json" ? formatJson(violations, summary, what) : format === "github" ? formatGithub(violations, summary, what) : formatText(violations, summary, what);
    (format === "text" && args.flags["pre-push"] ? process.stderr : process.stdout).write(text);
    if (shouldFail(summary, failOn)) process.exitCode = 1;
  },
  async measure() {
    const root = await gitRoot(process.cwd());
    const p = paths(root);
    const cfg = loadConfig(p);
    const file = requireRules(p);
    const measure = makeMeasurer(root, await listSourceFiles(root, cfg.exclude));
    const now = /* @__PURE__ */ new Date();
    const rows = [];
    for (const r of file.rules) {
      if (!r.check) continue;
      measureInto(r, { measure, now, enforceThreshold: cfg.enforceThreshold });
      const m = r.check.measured;
      const pct2 = m.files ? Math.round(m.conforming / m.files * 100) : 0;
      rows.push(`${r.check.severity.padEnd(7)} ${String(pct2).padStart(3)}% of ${String(m.files).padStart(4)} files conform  ${r.id}${r.check.pinned ? " (pinned)" : ""}${r.status !== "active" ? ` [${r.status}]` : ""}`);
    }
    saveRules(p, file);
    process.stdout.write(rows.length ? rows.join("\n") + "\n" : "No rules have checks yet. Run /ghost:learn --from-code.\n");
  },
  async enforce(args) {
    await pinSeverity(args, "error");
  },
  async advise(args) {
    await pinSeverity(args, "warning");
  },
  async "install-hook"(args) {
    const root = await gitRoot(process.cwd());
    const bundle = fileURLToPath2(import.meta.url);
    if (!bundle.endsWith(".mjs")) throw new GhostError("not-built", "install-hook must run from the built CLI (dist/cli.mjs).", "Run `npm run build` first.");
    const st = await installHook(root, bundle, args.flags.force === true);
    const rules = loadRules(paths(root))?.rules ?? [];
    const errors = rules.filter((r) => r.status === "active" && r.check?.severity === "error").length;
    const warnings = rules.filter((r) => r.status === "active" && r.check?.severity === "warning").length;
    process.stdout.write(
      `Installed the ghost-reviewer pre-push hook v${st.version} in ${st.dir}${st.chained ? " (your previous hook runs first, as pre-push.local)" : ""}.
Every push is checked against ${errors} blocking and ${warnings} advisory rule checks. Skip once with \`git push --no-verify\`.
`
    );
  },
  async "uninstall-hook"() {
    const root = await gitRoot(process.cwd());
    const r = await uninstallHook(root);
    process.stdout.write(r.removed ? `Removed the ghost-reviewer pre-push hook${r.restored ? " and restored your previous hook" : ""}.
` : "No ghost-reviewer pre-push hook installed.\n");
  },
  async "hook-status"() {
    const st = await hookStatus(await gitRoot(process.cwd()));
    process.stdout.write(JSON.stringify({ ...st, cliVersion: VERSION }, null, 2) + "\n");
  },
  async version() {
    process.stdout.write(`${VERSION}
`);
  },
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
async function pinSeverity(args, severity) {
  const id = args._[0];
  if (!id) throw new GhostError("usage", `Usage: ghost ${severity === "error" ? "enforce" : "advise"} <rule-id>`);
  const p = await repoPaths();
  const file = requireRules(p);
  const rule = file.rules.find((r) => r.id === id);
  if (!rule) throw new GhostError("unknown-rule", `No rule with id "${id}".`, "Run `/ghost:rules` to list ids.");
  if (!rule.check) throw new GhostError("no-check", `Rule "${id}" has no automatic check.`, "Only rules with a forbid/require pattern can be enforced. Add one in rules.json or re-run /ghost:learn.");
  rule.check.severity = severity;
  rule.check.pinned = true;
  saveRules(p, file);
  process.stdout.write(`${id}: ${severity === "error" ? "enforced (blocks pushes and CI)" : "advisory (reported, never blocks)"}
`);
}
async function setStatus(args, status) {
  const id = args._[0];
  if (!id) throw new GhostError("usage", `Usage: ghost ${status === "muted" ? "mute" : "unmute"} <rule-id>`);
  const p = await repoPaths();
  const file = requireRules(p);
  const rule = file.rules.find((r) => r.id === id);
  if (!rule) throw new GhostError("unknown-rule", `No rule with id "${id}".`, "Run `/ghost:rules` to list ids.");
  const cfg = loadConfig(p);
  rule.status = status;
  const comments = new Map(loadComments(p).map((c) => [c.id, c]));
  const ctx = { comments, now: /* @__PURE__ */ new Date(), minOccurrences: cfg.minOccurrences, minCodeFiles: cfg.minCodeFiles };
  file.rules = sortRules(file.rules.map((r) => r.id === id ? recompute(r, ctx) : r));
  saveRules(p, file);
  process.stdout.write(`${id}: ${file.rules.find((r) => r.id === id).status}
`);
}
async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.flags.version || args._[0] === "--version") {
    process.stdout.write(`${VERSION}
`);
    return;
  }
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
  process.exit(2);
});
export {
  intFlag,
  parseArgs,
  strFlag
};
