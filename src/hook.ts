/**
 * Claude Code hooks for Edit/Write/MultiEdit/NotebookEdit.
 *
 * PreToolUse: injects the few team rules that apply to the file Claude is about to edit.
 * PostToolUse: runs the rules' deterministic checks on what the edit added. A violation of an enforced
 * rule is fed straight back to Claude ("decision": "block"), so it fixes the code before moving on.
 * Hard requirements: fast (pure fs + regex, no network, no child processes), and any problem in ghost
 * itself results in a silent exit 0.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { addedLines, checkChange, checksFor, type Violation } from "./check.ts";
import { matchAny, normalizePath } from "./glob.ts";
import type { Rule, RulesFile } from "./types.ts";

export interface HookInput {
  session_id?: string;
  cwd?: string;
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: {
    file_path?: string;
    notebook_path?: string;
    /** Write */
    content?: string;
    /** Edit */
    new_string?: string;
    /** MultiEdit */
    edits?: Array<{ new_string?: string }>;
  };
}

const RULES_REL = join(".claude", "ghost", "rules.json");
const MAX_CONTEXT_CHARS = 2000;
const DEFAULT_MAX_RULES = 5;

/** The repo root holding rules.json: the project dir if it has one, else the nearest ancestor of the file. */
export function findRulesRoot(file: string, projectDir: string | undefined): string | null {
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

export function selectRules(rules: readonly Rule[], relPath: string, max: number): Rule[] {
  return rules
    .filter((r) => r.status === "active" && matchAny(relPath, r.globs))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, max);
}

function oneLine(code: string | undefined, limit = 110): string | null {
  if (!code) return null;
  const flat = code.replace(/\s*\n\s*/g, " ⏎ ").trim();
  return flat.length <= limit ? flat : null;
}

export function formatContext(relPath: string, rules: readonly Rule[]): string {
  const lines = [`[ghost-reviewer] Team conventions for ${relPath}, learned from this repo's PR reviews and code. Follow them in this edit:`];
  rules.forEach((r, i) => {
    const seen: string[] = [];
    if (r.occurrences) {
      const prs = new Set(r.evidence.map((e) => e.pr)).size;
      seen.push(`${r.occurrences}× in ${prs} PRs${r.reviewers[0] ? `, mostly @${r.reviewers[0].login}` : ""}`);
    }
    const files = new Set((r.codeEvidence ?? []).map((c) => c.path));
    if (files.size) seen.push(`followed in ${files.size} files, e.g. ${[...files][0]}`);
    const enforced = r.check?.severity === "error" ? " [checked automatically: violations block the edit and the push]" : "";
    lines.push(`${i + 1}. ${r.title}: ${r.description} (${seen.join("; ")})${enforced}`);
    const bad = oneLine(r.code?.bad);
    const good = oneLine(r.code?.good);
    if (bad && good) lines.push(`   Avoid \`${bad}\` → prefer \`${good}\``);
    else if (good) lines.push(`   Prefer \`${good}\``);
  });
  let text = lines.join("\n");
  if (text.length > MAX_CONTEXT_CHARS) text = text.slice(0, MAX_CONTEXT_CHARS - 1) + "…";
  return text;
}

function maxRules(root: string): number {
  try {
    const cfg = JSON.parse(readFileSync(join(root, ".claude", "ghost", "config.json"), "utf8")) as { hookMaxRules?: unknown };
    const n = Number(cfg.hookMaxRules);
    return Number.isInteger(n) && n > 0 ? Math.min(n, 15) : DEFAULT_MAX_RULES;
  } catch {
    return DEFAULT_MAX_RULES;
  }
}

/** Once per session per file (and per rule set): don't repeat the same context on every edit. */
function seenFile(sessionId: string, stateDir: string): string {
  return join(stateDir, `${sessionId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80)}.json`);
}

function alreadyInjected(sessionId: string | undefined, key: string, stateDir: string): boolean {
  if (!sessionId) return false;
  try {
    const seen = JSON.parse(readFileSync(seenFile(sessionId, stateDir), "utf8")) as Record<string, true>;
    return seen[key] === true;
  } catch {
    return false;
  }
}

const WEEK_MS = 7 * 86_400_000;

export function pruneOldSessions(stateDir: string, now = Date.now()): void {
  try {
    for (const name of readdirSync(stateDir)) {
      if (!name.endsWith(".json")) continue;
      const f = join(stateDir, name);
      if (now - statSync(f).mtimeMs > WEEK_MS) unlinkSync(f);
    }
  } catch {
    // missing dir or races with another session: ignore
  }
}

function markInjected(sessionId: string | undefined, key: string, stateDir: string): void {
  if (!sessionId) return;
  const file = seenFile(sessionId, stateDir);
  let seen: Record<string, true> = {};
  try {
    seen = JSON.parse(readFileSync(file, "utf8")) as Record<string, true>;
  } catch {
    // First write for this session: a cheap moment to drop state of sessions older than a week.
    pruneOldSessions(stateDir);
  }
  seen[key] = true;
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(file, JSON.stringify(seen));
}

export interface HookEnv {
  projectDir?: string;
  stateDir?: string;
}

interface Target {
  file: string;
  root: string;
  relPath: string;
  rules: Rule[];
}

function target(input: HookInput, env: HookEnv): Target | null {
  const raw = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  if (!raw) return null;
  const base = input.cwd ?? env.projectDir ?? process.cwd();
  const file = isAbsolute(raw) ? raw : resolve(base, raw);
  const root = findRulesRoot(file, env.projectDir ?? input.cwd);
  if (!root) return null;
  const relPath = normalizePath(relative(root, file));
  if (!relPath || relPath.startsWith("../") || relPath.startsWith(".claude/")) return null;
  const rulesFile = JSON.parse(readFileSync(join(root, RULES_REL), "utf8")) as RulesFile;
  return { file, root, relPath, rules: rulesFile.rules ?? [] };
}

/** Returns the hook's stdout JSON, or null for "say nothing". */
export function runHook(input: HookInput, env: HookEnv = {}): string | null {
  if (input.hook_event_name === "PostToolUse") return runPostHook(input, env);
  const t = target(input, env);
  if (!t) return null;
  const { file, root, relPath } = t;
  const stateDir = env.stateDir ?? join(tmpdir(), "ghost-reviewer");
  // Remember files this edit creates: `require` checks only apply to new files.
  if (!existsSync(file) && checksFor(relPath, t.rules).length) markInjected(input.session_id, `new::${relPath}`, stateDir);

  const rules = selectRules(t.rules, relPath, maxRules(root));
  if (!rules.length) return null;

  const key = `${relPath}::${rules.map((r) => r.id).join(",")}`;
  if (alreadyInjected(input.session_id, key, stateDir)) return null;
  markInjected(input.session_id, key, stateDir);

  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      additionalContext: formatContext(relPath, rules),
    },
  });
}

/** Where each piece of new text landed in the file, as added lines with their line numbers. */
function locate(content: string, piece: string): ReturnType<typeof addedLines> {
  const idx = piece ? content.indexOf(piece) : -1;
  if (idx < 0) return addedLines(piece, 1);
  const before = content.slice(0, idx);
  const line = before.split("\n").length;
  const prevLine = before.split("\n").slice(-2, -1)[0];
  return addedLines(piece, line, before.endsWith("\n") ? prevLine : undefined);
}

export function formatViolations(relPath: string, violations: readonly Violation[]): string {
  const lines = violations.map((v) => `- ${relPath}:${v.line} [${v.ruleId}] ${v.message}${v.text ? `\n    > ${v.text}` : ""}`);
  return lines.join("\n");
}

/** PostToolUse: check what the edit added; block (feed back to Claude) on enforced violations. */
export function runPostHook(input: HookInput, env: HookEnv = {}): string | null {
  const t = target(input, env);
  if (!t || !checksFor(t.relPath, t.rules).length) return null;
  let content: string;
  try {
    content = readFileSync(t.file, "utf8").replace(/\r\n?/g, "\n");
  } catch {
    return null;
  }
  const ti = input.tool_input ?? {};
  const pieces: string[] =
    input.tool_name === "Write" && typeof ti.content === "string"
      ? [content]
      : input.tool_name === "MultiEdit"
        ? (ti.edits ?? []).map((e) => e.new_string ?? "").filter(Boolean)
        : typeof ti.new_string === "string"
          ? [ti.new_string]
          : [];
  if (!pieces.length) return null;
  const stateDir = env.stateDir ?? join(tmpdir(), "ghost-reviewer");
  const isNew = alreadyInjected(input.session_id, `new::${t.relPath}`, stateDir);
  const added = pieces.flatMap((p) => locate(content, p.replace(/\r\n?/g, "\n")));
  const violations = checkChange({ path: t.relPath, added, isNew, content }, t.rules);
  if (!violations.length) return null;

  const errors = violations.filter((v) => v.severity === "error");
  const warnings = violations.filter((v) => v.severity === "warning");
  if (errors.length) {
    const reason =
      `[ghost-reviewer] This edit breaks ${errors.length === 1 ? "an enforced team rule" : `${errors.length} enforced team rules`} (learned from this repo's code and reviews; it would also fail the pre-push check):\n` +
      formatViolations(t.relPath, errors) +
      (warnings.length ? `\nAlso (advisory):\n${formatViolations(t.relPath, warnings)}` : "") +
      "\nFix the code now. If this is a deliberate exception, keep it and add a comment `ghost-ignore: <rule-id> (reason)` on that line.";
    return JSON.stringify({ decision: "block", reason });
  }
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PostToolUse",
      additionalContext: `[ghost-reviewer] Advisory team rules this edit doesn't follow (fix if reasonable):\n${formatViolations(t.relPath, warnings)}`,
    },
  });
}

function main(): void {
  try {
    const stdin = readFileSync(0, "utf8");
    const input = JSON.parse(stdin) as HookInput;
    const out = runHook(input, { projectDir: process.env.CLAUDE_PROJECT_DIR });
    if (out) process.stdout.write(out);
  } catch {
    // Never block or disturb an edit because of ghost-reviewer.
  }
  process.exit(0);
}

// Run only when executed directly (the test suite imports runHook).
if (process.argv[1] && /hook\.(mjs|ts|js)$/.test(process.argv[1])) main();
