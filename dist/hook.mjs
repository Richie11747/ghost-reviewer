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
function addedLines(text, firstLine = 1, before) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  return lines.map((t, i) => ({ line: firstLine + i, text: t, prev: i === 0 ? before : lines[i - 1] }));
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
    const enforced = r.check?.severity === "error" ? " [checked automatically: violations block the edit and the push]" : "";
    lines.push(`${i + 1}. ${r.title}: ${r.description} (${seen.join("; ")})${enforced}`);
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
function target(input, env) {
  const raw = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  if (!raw) return null;
  const base = input.cwd ?? env.projectDir ?? process.cwd();
  const file = isAbsolute(raw) ? raw : resolve(base, raw);
  const root = findRulesRoot(file, env.projectDir ?? input.cwd);
  if (!root) return null;
  const relPath = normalizePath(relative(root, file));
  if (!relPath || relPath.startsWith("../") || relPath.startsWith(".claude/")) return null;
  const rulesFile = JSON.parse(readFileSync(join(root, RULES_REL), "utf8"));
  return { file, root, relPath, rules: rulesFile.rules ?? [] };
}
function runHook(input, env = {}) {
  if (input.hook_event_name === "PostToolUse") return runPostHook(input, env);
  const t = target(input, env);
  if (!t) return null;
  const { file, root, relPath } = t;
  const stateDir = env.stateDir ?? join(tmpdir(), "ghost-reviewer");
  if (!existsSync(file) && checksFor(relPath, t.rules).length) markInjected(input.session_id, `new::${relPath}`, stateDir);
  const rules = selectRules(t.rules, relPath, maxRules(root));
  if (!rules.length) return null;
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
function locate(content, piece) {
  const idx = piece ? content.indexOf(piece) : -1;
  if (idx < 0) return addedLines(piece, 1);
  const before = content.slice(0, idx);
  const line = before.split("\n").length;
  const prevLine = before.split("\n").slice(-2, -1)[0];
  return addedLines(piece, line, before.endsWith("\n") ? prevLine : void 0);
}
function formatViolations(relPath, violations) {
  const lines = violations.map((v) => `- ${relPath}:${v.line} [${v.ruleId}] ${v.message}${v.text ? `
    > ${v.text}` : ""}`);
  return lines.join("\n");
}
function runPostHook(input, env = {}) {
  const t = target(input, env);
  if (!t || !checksFor(t.relPath, t.rules).length) return null;
  let content;
  try {
    content = readFileSync(t.file, "utf8").replace(/\r\n?/g, "\n");
  } catch {
    return null;
  }
  const ti = input.tool_input ?? {};
  const pieces = input.tool_name === "Write" && typeof ti.content === "string" ? [content] : input.tool_name === "MultiEdit" ? (ti.edits ?? []).map((e) => e.new_string ?? "").filter(Boolean) : typeof ti.new_string === "string" ? [ti.new_string] : [];
  if (!pieces.length) return null;
  const stateDir = env.stateDir ?? join(tmpdir(), "ghost-reviewer");
  const isNew = alreadyInjected(input.session_id, `new::${t.relPath}`, stateDir);
  const added = pieces.flatMap((p) => locate(content, p.replace(/\r\n?/g, "\n")));
  const violations = checkChange({ path: t.relPath, added, isNew, content }, t.rules);
  if (!violations.length) return null;
  const errors = violations.filter((v) => v.severity === "error");
  const warnings = violations.filter((v) => v.severity === "warning");
  if (errors.length) {
    const reason = `[ghost-reviewer] This edit breaks ${errors.length === 1 ? "an enforced team rule" : `${errors.length} enforced team rules`} (learned from this repo's code and reviews; it would also fail the pre-push check):
` + formatViolations(t.relPath, errors) + (warnings.length ? `
Also (advisory):
${formatViolations(t.relPath, warnings)}` : "") + "\nFix the code now. If this is a deliberate exception, keep it and add a comment `ghost-ignore: <rule-id> (reason)` on that line.";
    return JSON.stringify({ decision: "block", reason });
  }
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PostToolUse",
      additionalContext: `[ghost-reviewer] Advisory team rules this edit doesn't follow (fix if reasonable):
${formatViolations(t.relPath, warnings)}`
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
  formatViolations,
  pruneOldSessions,
  runHook,
  runPostHook,
  selectRules
};
