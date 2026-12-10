import { matchAny } from "./glob.ts";
import type { FileDiff } from "./diff.ts";
import type { Rule, RuleCheck } from "./types.ts";

/**
 * The deterministic enforcement engine: no model, no network, pure regex over changed code.
 *
 * Only what a change adds is checked: `forbid` patterns against added lines, `require` patterns against
 * added files. Existing code never fails a check, so teams adopt it without a cleanup sprint.
 * Used by `ghost check` (terminal, git pre-push hook, CI) and the post-edit hook in Claude Code.
 *
 * Exceptions are explicit and reviewable, in the code itself:
 *   foo(); // ghost-ignore: rule-id (reason)          on the line, or on the line above it
 *   # ghost-ignore-file: rule-id                     anywhere in the file
 *   ghost-ignore with no rule id                      silences every rule for that line
 */

export const MAX_PATTERN_LENGTH = 300;
const MAX_LINE_LENGTH = 2000;

export type Severity = "error" | "warning";

export interface Violation {
  ruleId: string;
  title: string;
  severity: Severity;
  path: string;
  line: number;
  message: string;
  /** The offending line (forbid), or null (require). */
  text: string | null;
}

/** Validates a proposed check. Returns an error message, or null when it is usable. */
export function checkProblem(check: { forbid?: unknown; require?: unknown; ignoreCase?: unknown }): string | null {
  const { forbid, require } = check;
  if ((forbid === undefined) === (require === undefined)) return 'needs exactly one of "forbid" or "require"';
  const pattern = forbid ?? require;
  if (typeof pattern !== "string" || !pattern.trim()) return "pattern must be a non-empty string";
  if (pattern.length > MAX_PATTERN_LENGTH) return `pattern longer than ${MAX_PATTERN_LENGTH} characters`;
  let re: RegExp;
  try {
    re = new RegExp(pattern, check.ignoreCase ? "im" : "m");
  } catch (e) {
    return `invalid regex: ${(e as Error).message}`;
  }
  // A pattern that matches an empty string would flag every line (forbid) or pass every file (require).
  if (re.test("")) return "pattern matches an empty string, so it can't tell good code from bad";
  if (/\([^)]*[+*][^)]*\)[+*{]/.test(pattern)) return "nested quantifiers like (a+)+ risk catastrophic backtracking";
  return null;
}

const cache = new Map<string, RegExp | null>();
function compile(check: Pick<RuleCheck, "forbid" | "require" | "ignoreCase">): RegExp | null {
  const pattern = check.forbid ?? check.require ?? "";
  const key = `${check.ignoreCase ? "i" : ""}|${check.forbid !== undefined ? "f" : "r"}|${pattern}`;
  let re = cache.get(key);
  if (re === undefined) {
    re = checkProblem(check) ? null : new RegExp(pattern, check.ignoreCase ? "im" : "m");
    cache.set(key, re);
  }
  return re;
}

/** Active rules with a usable check that apply to `path`. */
export function checksFor(path: string, rules: readonly Rule[]): Rule[] {
  return rules.filter((r) => r.status === "active" && r.check && compile(r.check) && matchAny(path, r.globs));
}

const IGNORE_LINE = /ghost-ignore(?!-file)\b:?\s*([A-Za-z0-9_,\s-]*)/;
const IGNORE_FILE = /ghost-ignore-file\b:?\s*([A-Za-z0-9_,\s-]*)/g;

function idsOf(list: string | undefined): string[] {
  return (list ?? "").split(/[\s,]+/).filter(Boolean);
}

function lineIgnores(text: string | undefined, ruleId: string): boolean {
  const m = text?.match(IGNORE_LINE);
  if (!m) return false;
  const ids = idsOf(m[1]);
  return ids.length === 0 || ids.includes(ruleId);
}

function fileIgnores(text: string, ruleId: string): boolean {
  for (const m of text.matchAll(IGNORE_FILE)) {
    const ids = idsOf(m[1]);
    if (ids.length === 0 || ids.includes(ruleId)) return true;
  }
  return false;
}

export interface CheckInput {
  path: string;
  /** Added lines with their line numbers in the new file, and the line just before each. */
  added: ReadonlyArray<{ line: number; text: string; prev?: string }>;
  /** True when the change creates the file. */
  isNew: boolean;
  /** Full new content, when known (for `allFiles` require checks and file-level ignores). */
  content?: string;
}

/** Turns one file of a unified diff into a CheckInput. */
export function fromDiff(f: FileDiff, content?: string): CheckInput {
  const added: Array<{ line: number; text: string; prev?: string }> = [];
  for (const h of f.hunks) {
    let prev: string | undefined;
    for (const l of h.lines) {
      if (l.type === "+" && l.newLine !== undefined) added.push({ line: l.newLine, text: l.text, prev });
      if (l.type !== "-") prev = l.text;
    }
  }
  return { path: f.path, added, isNew: f.status === "added", content };
}

/** Lines of `text` as an all-added change starting at `firstLine`. */
export function addedLines(text: string, firstLine = 1, before?: string): CheckInput["added"] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  return lines.map((t, i) => ({ line: firstLine + i, text: t, prev: i === 0 ? before : lines[i - 1] }));
}

export function checkChange(input: CheckInput, rules: readonly Rule[]): Violation[] {
  const out: Violation[] = [];
  const applicable = checksFor(input.path, rules);
  if (!applicable.length) return out;
  const whole = input.content ?? input.added.map((a) => a.text).join("\n");
  for (const rule of applicable) {
    const check = rule.check!;
    const re = compile(check)!;
    if (fileIgnores(whole, rule.id)) continue;
    const base = { ruleId: rule.id, title: rule.title, severity: check.severity, path: input.path, message: check.message?.trim() || rule.title };
    if (check.forbid !== undefined) {
      for (const a of input.added) {
        const text = a.text.length > MAX_LINE_LENGTH ? a.text.slice(0, MAX_LINE_LENGTH) : a.text;
        if (!re.test(text)) continue;
        if (lineIgnores(a.text, rule.id) || lineIgnores(a.prev, rule.id)) continue;
        out.push({ ...base, line: a.line, text: a.text.trim().slice(0, 200) });
      }
    } else if (input.isNew || (check.allFiles && input.content !== undefined)) {
      if (whole.trim() && !re.test(whole)) out.push({ ...base, line: 1, text: null });
    }
  }
  return out.sort((a, b) => a.line - b.line || a.ruleId.localeCompare(b.ruleId));
}

/**
 * Measures a check against existing files: how many already conform. This is the evidence that a check
 * describes how the team really writes code, and decides whether it may block a push.
 */
export function measureCheck(check: Pick<RuleCheck, "forbid" | "require" | "ignoreCase">, files: ReadonlyArray<{ content: string }>): { files: number; conforming: number } {
  const re = compile(check);
  if (!re) return { files: 0, conforming: 0 };
  let conforming = 0;
  for (const f of files) {
    if (check.forbid !== undefined) {
      const bad = f.content.split(/\r?\n/).some((l) => re.test(l.length > MAX_LINE_LENGTH ? l.slice(0, MAX_LINE_LENGTH) : l) && !IGNORE_LINE.test(l));
      if (!bad) conforming++;
    } else if (re.test(f.content)) conforming++;
  }
  return { files: files.length, conforming };
}

/** Error only when enough existing files were measured and nearly all of them already conform. */
export function severityFor(measured: { files: number; conforming: number } | undefined, threshold: number, minFiles = 3): Severity {
  if (!measured || measured.files < minFiles) return "warning";
  return measured.conforming / measured.files >= threshold ? "error" : "warning";
}

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

export interface CheckSummary {
  files: number;
  rulesWithChecks: number;
  errors: number;
  warnings: number;
}

export function summarize(violations: readonly Violation[], files: number, rulesWithChecks: number): CheckSummary {
  return {
    files,
    rulesWithChecks,
    errors: violations.filter((v) => v.severity === "error").length,
    warnings: violations.filter((v) => v.severity === "warning").length,
  };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function formatText(violations: readonly Violation[], s: CheckSummary, what: string): string {
  if (!s.rulesWithChecks) {
    return `ghost check: no enforceable team rules yet (${what}). Learn some with /ghost:learn --from-code.\n`;
  }
  if (!violations.length) return `ghost check: ✓ ${plural(s.files, "changed file")} pass ${plural(s.rulesWithChecks, "team rule check")} (${what})\n`;
  const out: string[] = [];
  let file = "";
  for (const v of violations) {
    if (v.path !== file) {
      file = v.path;
      out.push(file === violations[0]!.path ? v.path : `\n${v.path}`);
    }
    out.push(`  ${String(v.line).padStart(4)}  ${v.severity === "error" ? "error  " : "warning"}  ${v.message}  [${v.ruleId}]`);
    if (v.text) out.push(`        │ ${v.text}`);
  }
  out.push("", `ghost check: ${plural(s.errors, "error")}, ${plural(s.warnings, "warning")} in ${plural(s.files, "changed file")} (${what})`);
  if (s.errors) {
    out.push(
      "Fix them, or mark a deliberate exception in the code: `ghost-ignore: <rule-id> (reason)`.",
      "Skip once: `git push --no-verify`. Turn a rule into a warning: `ghost-reviewer advise <rule-id>`.",
    );
  }
  return out.join("\n") + "\n";
}

function ghEscape(s: string, prop = false): string {
  let out = s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  if (prop) out = out.replace(/:/g, "%3A").replace(/,/g, "%2C");
  return out;
}

/** GitHub Actions workflow commands: annotations right on the PR diff. */
export function formatGithub(violations: readonly Violation[], s: CheckSummary, what: string): string {
  const lines = violations.map(
    (v) => `::${v.severity} file=${ghEscape(v.path, true)},line=${v.line},title=${ghEscape(`ghost: ${v.ruleId}`, true)}::${ghEscape(v.message)}`,
  );
  lines.push(`ghost check: ${plural(s.errors, "error")}, ${plural(s.warnings, "warning")} in ${plural(s.files, "changed file")} (${what})`);
  return lines.join("\n") + "\n";
}

export function formatJson(violations: readonly Violation[], s: CheckSummary, what: string): string {
  return JSON.stringify({ checked: what, summary: s, violations }, null, 2) + "\n";
}

export function shouldFail(s: CheckSummary, failOn: "error" | "warning" | "never"): boolean {
  if (failOn === "never") return false;
  return failOn === "warning" ? s.errors + s.warnings > 0 : s.errors > 0;
}
