/**
 * PreToolUse hook for Edit/Write/MultiEdit/NotebookEdit.
 *
 * Injects the few team rules that apply to the file Claude is about to edit, as additionalContext.
 * Hard requirements: fast (pure fs + regex, no network, no child processes) and never blocks an edit:
 * any problem results in a silent exit 0.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { matchAny, normalizePath } from "./glob.ts";
import type { Rule, RulesFile } from "./types.ts";

export interface HookInput {
  session_id?: string;
  cwd?: string;
  tool_name?: string;
  tool_input?: { file_path?: string; notebook_path?: string };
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
    lines.push(`${i + 1}. ${r.title}: ${r.description} (${seen.join("; ")})`);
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

/** Returns the hook's stdout JSON, or null for "say nothing". */
export function runHook(input: HookInput, env: HookEnv = {}): string | null {
  const raw = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  if (!raw) return null;
  const base = input.cwd ?? env.projectDir ?? process.cwd();
  const file = isAbsolute(raw) ? raw : resolve(base, raw);
  const root = findRulesRoot(file, env.projectDir ?? input.cwd);
  if (!root) return null;

  const relPath = normalizePath(relative(root, file));
  if (!relPath || relPath.startsWith("../") || relPath.startsWith(".claude/")) return null;

  const rulesFile = JSON.parse(readFileSync(join(root, RULES_REL), "utf8")) as RulesFile;
  const rules = selectRules(rulesFile.rules ?? [], relPath, maxRules(root));
  if (!rules.length) return null;

  const stateDir = env.stateDir ?? join(tmpdir(), "ghost-reviewer");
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
