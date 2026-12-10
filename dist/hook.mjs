// src/hook.ts
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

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

// src/hook.ts
var RULES_REL = join(".claude", "ghost", "rules.json");
var MAX_CONTEXT_CHARS = 2e3;
var DEFAULT_MAX_RULES = 5;
function findRulesRoot(file, projectDir) {
  if (projectDir && existsSync(join(projectDir, RULES_REL))) return projectDir;
  let dir = dirname(file);
  for (let i = 0; i < 30; i++) {
    if (existsSync(join(dir, RULES_REL))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}
function selectRules(rules, relPath, max) {
  return rules.filter((r) => r.status === "active" && matchAny(relPath, r.globs)).sort((a, b) => b.weight - a.weight).slice(0, max);
}
function oneLine(code, limit = 110) {
  if (!code) return null;
  const flat = code.replace(/\s*\n\s*/g, " \u23CE ").trim();
  return flat.length <= limit ? flat : null;
}
function formatContext(relPath, rules) {
  const lines = [`[ghost-reviewer] Team conventions for ${relPath}, learned from this repo's PR reviews and code. Follow them in this edit:`];
  rules.forEach((r, i) => {
    const seen = [];
    if (r.occurrences) {
      const prs = new Set(r.evidence.map((e) => e.pr)).size;
      seen.push(`${r.occurrences}\xD7 in ${prs} PRs${r.reviewers[0] ? `, mostly @${r.reviewers[0].login}` : ""}`);
    }
    const files = new Set((r.codeEvidence ?? []).map((c) => c.path));
    if (files.size) seen.push(`followed in ${files.size} files, e.g. ${[...files][0]}`);
    lines.push(`${i + 1}. ${r.title}: ${r.description} (${seen.join("; ")})`);
    const bad = oneLine(r.code?.bad);
    const good = oneLine(r.code?.good);
    if (bad && good) lines.push(`   Avoid \`${bad}\` \u2192 prefer \`${good}\``);
    else if (good) lines.push(`   Prefer \`${good}\``);
  });
  let text = lines.join("\n");
  if (text.length > MAX_CONTEXT_CHARS) text = text.slice(0, MAX_CONTEXT_CHARS - 1) + "\u2026";
  return text;
}
function maxRules(root) {
  try {
    const cfg = JSON.parse(readFileSync(join(root, ".claude", "ghost", "config.json"), "utf8"));
    const n = Number(cfg.hookMaxRules);
    return Number.isInteger(n) && n > 0 ? Math.min(n, 15) : DEFAULT_MAX_RULES;
  } catch {
    return DEFAULT_MAX_RULES;
  }
}
function seenFile(sessionId, stateDir) {
  return join(stateDir, `${sessionId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80)}.json`);
}
function alreadyInjected(sessionId, key, stateDir) {
  if (!sessionId) return false;
  try {
    const seen = JSON.parse(readFileSync(seenFile(sessionId, stateDir), "utf8"));
    return seen[key] === true;
  } catch {
    return false;
  }
}
var WEEK_MS = 7 * 864e5;
function pruneOldSessions(stateDir, now = Date.now()) {
  try {
    for (const name of readdirSync(stateDir)) {
      if (!name.endsWith(".json")) continue;
      const f = join(stateDir, name);
      if (now - statSync(f).mtimeMs > WEEK_MS) unlinkSync(f);
    }
  } catch {
  }
}
function markInjected(sessionId, key, stateDir) {
  if (!sessionId) return;
  const file = seenFile(sessionId, stateDir);
  let seen = {};
  try {
    seen = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    pruneOldSessions(stateDir);
  }
  seen[key] = true;
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(file, JSON.stringify(seen));
}
function runHook(input, env = {}) {
  const raw = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  if (!raw) return null;
  const base = input.cwd ?? env.projectDir ?? process.cwd();
  const file = isAbsolute(raw) ? raw : resolve(base, raw);
  const root = findRulesRoot(file, env.projectDir ?? input.cwd);
  if (!root) return null;
  const relPath = normalizePath(relative(root, file));
  if (!relPath || relPath.startsWith("../") || relPath.startsWith(".claude/")) return null;
  const rulesFile = JSON.parse(readFileSync(join(root, RULES_REL), "utf8"));
  const rules = selectRules(rulesFile.rules ?? [], relPath, maxRules(root));
  if (!rules.length) return null;
  const stateDir = env.stateDir ?? join(tmpdir(), "ghost-reviewer");
  const key = `${relPath}::${rules.map((r) => r.id).join(",")}`;
  if (alreadyInjected(input.session_id, key, stateDir)) return null;
  markInjected(input.session_id, key, stateDir);
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      additionalContext: formatContext(relPath, rules)
    }
  });
}
function main() {
  try {
    const stdin = readFileSync(0, "utf8");
    const input = JSON.parse(stdin);
    const out = runHook(input, { projectDir: process.env.CLAUDE_PROJECT_DIR });
    if (out) process.stdout.write(out);
  } catch {
  }
  process.exit(0);
}
if (process.argv[1] && /hook\.(mjs|ts|js)$/.test(process.argv[1])) main();
export {
  findRulesRoot,
  formatContext,
  pruneOldSessions,
  runHook,
  selectRules
};
