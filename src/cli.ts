#!/usr/bin/env node
import { existsSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { formatGithub, formatJson, formatText, shouldFail } from "./check.ts";
import { hookStatus, installHook, runCheck, uninstallHook, type CheckMode } from "./enforce.ts";
import { VERSION } from "./version.ts";
import { loadConfig } from "./config.ts";
import { buildReviewContext, collectDiff, collectPrDiff } from "./diff.ts";
import { renderDoctor, runDoctor } from "./doctor.ts";
import { formatError, GhostError } from "./errors.ts";
import { gitRoot } from "./github.ts";
import { listBatches, runFetch } from "./learn.ts";
import { applyOps, batchCommentIds, measureInto, recompute, rulesIndex, sortRules, validateClusterFile } from "./merge.ts";
import { renderRulesMd } from "./render.ts";
import { listCodeBatches, listSourceFiles, makeMeasurer, readSnippet, runScan } from "./scan.ts";
import { renderStats } from "./stats.ts";
import {
  emptyRules,
  loadComments,
  loadRules,
  loadState,
  paths,
  readJson,
  readJsonl,
  requireRules,
  writeJson,
  writeJsonl,
  writeText,
  type Paths,
} from "./store.ts";
import type { ReviewComment, RulesFile, RuleStatus, ScanState } from "./types.ts";

/**
 * ghost CLI — the deterministic half of ghost-reviewer.
 * Skills (/ghost:learn, /ghost:review, /ghost:stats) call it; Claude does the judgement.
 */

export interface ParsedArgs {
  _: string[];
  flags: Record<string, string | boolean>;
}

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const out: ParsedArgs = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) {
        out.flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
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

export function intFlag(flags: ParsedArgs["flags"], name: string): number | undefined {
  const v = flags[name];
  if (v === undefined || v === true) return undefined;
  const n = Number.parseInt(String(v), 10);
  if (!Number.isFinite(n) || n <= 0) throw new GhostError("bad-flag", `--${name} must be a positive integer, got "${String(v)}".`);
  return n;
}

export function strFlag(flags: ParsedArgs["flags"], name: string): string | undefined {
  const v = flags[name];
  return typeof v === "string" ? v : undefined;
}

const HELP = `ghost — learn your team's review rules from GitHub PR history and from the code itself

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

type Handler = (args: ParsedArgs) => Promise<void>;

async function repoPaths(): Promise<Paths> {
  return paths(await gitRoot(process.cwd()));
}

function saveRules(p: Paths, file: RulesFile): void {
  writeJson(p.rulesJson, file);
  writeText(p.rulesMd, renderRulesMd(file));
}

const commands: Record<string, Handler> = {
  async merge(args) {
    const file = args._[0];
    if (!file) throw new GhostError("usage", "Usage: ghost merge <clusters.json> [--batch <batch.md>]");
    const p = await repoPaths();
    const cfg = loadConfig(p);
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      throw new GhostError("bad-clusters", `Cannot read ${file}: ${(e as Error).message}`, "Write valid JSON and retry.");
    }
    const clusters = validateClusterFile(raw, file);
    const comments = new Map(loadComments(p).map((c) => [c.id, c]));
    const state = loadState(p, "");
    const scan = readJson<ScanState | null>(p.codeFiles, null);
    const root = dirname(dirname(p.dir));
    const current = loadRules(p) ?? emptyRules(state.repo || basename(root));
    const measure = clusters.ops.some((o) => o.check) ? makeMeasurer(root, await listSourceFiles(root, cfg.exclude)) : undefined;
    const { file: next, report } = applyOps(current, clusters.ops, {
      comments,
      now: new Date(),
      minOccurrences: cfg.minOccurrences,
      minCodeFiles: cfg.minCodeFiles,
      codeFiles: new Map((scan?.files ?? []).map((f) => [f.path, f.lines])),
      snippet: (path, line) => readSnippet(root, path, line),
      measure,
      enforceThreshold: cfg.enforceThreshold,
    });
    next.repo = state.repo || next.repo;
    next.source = {
      prsScanned: state.processedPrs.length,
      commentsKept: comments.size,
      lastMergedAt: state.lastMergedAt,
      ...(scan || current.source.filesScanned ? { filesScanned: scan?.files.length ?? current.source.filesScanned } : {}),
    };
    saveRules(p, next);

    // Mark the batch (or at least the referenced comments) as clustered.
    const batch = strFlag(args.flags, "batch");
    const consumed = new Set(batch && existsSync(batch) ? batchCommentIds(readFileSync(batch, "utf8")) : clusters.ops.flatMap((o) => o.commentIds ?? []));
    const pending = readJsonl<ReviewComment>(p.pending).filter((c) => !consumed.has(c.id));
    writeJsonl(p.pending, pending);
    if (batch && existsSync(batch)) rmSync(batch);

    process.stdout.write(
      JSON.stringify(
        {
          ...report,
          rules: { active: next.rules.filter((r) => r.status === "active").length, candidates: next.rules.filter((r) => r.status === "candidate").length },
          pendingComments: pending.length,
          remainingBatches: listBatches(p).length,
          remainingCodeBatches: listCodeBatches(p).length,
        },
        null,
        2,
      ) + "\n",
    );
  },

  async diff(args) {
    const root = await gitRoot(process.cwd());
    const p = paths(root);
    const rulesFile = requireRules(p);
    const cfg = loadConfig(p);
    const pr = intFlag(args.flags, "pr");
    const collected = pr
      ? await collectPrDiff(root, pr)
      : await collectDiff(root, { staged: args.flags.staged === true, base: strFlag(args.flags, "base") ?? cfg.baseBranch });
    const persona = strFlag(args.flags, "as")?.replace(/^@/, "");
    process.stdout.write(
      buildReviewContext(collected.files, rulesFile, {
        description: collected.description,
        persona,
        comments: persona ? loadComments(p) : undefined,
      }) + "\n",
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
    const state = existsSync(p.state) ? loadState(p, rulesFile.repo) : null;
    const md = renderStats({ rules: rulesFile, comments: loadComments(p), state, top: intFlag(args.flags, "top") });
    const out = strFlag(args.flags, "out") ?? p.statsMd;
    writeText(out, md);
    process.stdout.write(md);
    process.stderr.write(`ghost: wrote ${out}\n`);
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
    process.stdout.write(`wrote ${p.rulesMd}\n`);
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
      only: only ? only.split(",").map((g) => g.trim()).filter(Boolean) : undefined,
    });
    process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
  },

  async check(args) {
    const range = strFlag(args.flags, "range");
    let mode: CheckMode;
    if (args.flags["pre-push"]) {
      let stdin = "";
      try {
        stdin = readFileSync(0, "utf8");
      } catch {
        stdin = "";
      }
      mode = { kind: "pre-push", stdin };
    } else if (range) {
      const m = range.match(/^(.+?)\.\.\.?(.+)$/);
      if (!m) throw new GhostError("bad-flag", `--range must look like <from>..<to>, got "${range}".`);
      mode = { kind: "range", from: m[1]!, to: m[2]! };
    } else if (args.flags.staged) mode = { kind: "staged" };
    else mode = { kind: "working", base: strFlag(args.flags, "base") ?? null };

    const result = await runCheck(process.cwd(), mode);
    // Annotations by default in GitHub Actions, but a pre-push hook always talks to a human in a terminal.
    const format = strFlag(args.flags, "format") ?? (process.env.GITHUB_ACTIONS === "true" && mode.kind !== "pre-push" ? "github" : "text");
    const failOn = (strFlag(args.flags, "fail-on") ?? result.failOn) as "error" | "warning" | "never";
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
    const now = new Date();
    const rows: string[] = [];
    for (const r of file.rules) {
      if (!r.check) continue;
      measureInto(r, { measure, now, enforceThreshold: cfg.enforceThreshold });
      const m = r.check.measured!;
      const pct = m.files ? Math.round((m.conforming / m.files) * 100) : 0;
      rows.push(`${r.check.severity.padEnd(7)} ${String(pct).padStart(3)}% of ${String(m.files).padStart(4)} files conform  ${r.id}${r.check.pinned ? " (pinned)" : ""}${r.status !== "active" ? ` [${r.status}]` : ""}`);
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
    const bundle = fileURLToPath(import.meta.url);
    if (!bundle.endsWith(".mjs")) throw new GhostError("not-built", "install-hook must run from the built CLI (dist/cli.mjs).", "Run `npm run build` first.");
    const st = await installHook(root, bundle, args.flags.force === true);
    const rules = loadRules(paths(root))?.rules ?? [];
    const errors = rules.filter((r) => r.status === "active" && r.check?.severity === "error").length;
    const warnings = rules.filter((r) => r.status === "active" && r.check?.severity === "warning").length;
    process.stdout.write(
      `Installed the ghost-reviewer pre-push hook v${st.version} in ${st.dir}${st.chained ? " (your previous hook runs first, as pre-push.local)" : ""}.\n` +
        `Every push is checked against ${errors} blocking and ${warnings} advisory rule checks. Skip once with \`git push --no-verify\`.\n`,
    );
  },

  async "uninstall-hook"() {
    const root = await gitRoot(process.cwd());
    const r = await uninstallHook(root);
    process.stdout.write(r.removed ? `Removed the ghost-reviewer pre-push hook${r.restored ? " and restored your previous hook" : ""}.\n` : "No ghost-reviewer pre-push hook installed.\n");
  },

  async "hook-status"() {
    const st = await hookStatus(await gitRoot(process.cwd()));
    process.stdout.write(JSON.stringify({ ...st, cliVersion: VERSION }, null, 2) + "\n");
  },

  async version() {
    process.stdout.write(`${VERSION}\n`);
  },

  async fetch(args) {
    const summary = await runFetch({
      cwd: process.cwd(),
      prs: intFlag(args.flags, "prs"),
      full: args.flags.full === true,
      repo: strFlag(args.flags, "repo"),
    });
    process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
  },
};

async function pinSeverity(args: ParsedArgs, severity: "error" | "warning"): Promise<void> {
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
  process.stdout.write(`${id}: ${severity === "error" ? "enforced (blocks pushes and CI)" : "advisory (reported, never blocks)"}\n`);
}

async function setStatus(args: ParsedArgs, status: RuleStatus): Promise<void> {
  const id = args._[0];
  if (!id) throw new GhostError("usage", `Usage: ghost ${status === "muted" ? "mute" : "unmute"} <rule-id>`);
  const p = await repoPaths();
  const file = requireRules(p);
  const rule = file.rules.find((r) => r.id === id);
  if (!rule) throw new GhostError("unknown-rule", `No rule with id "${id}".`, "Run `/ghost:rules` to list ids.");
  const cfg = loadConfig(p);
  rule.status = status;
  const comments = new Map(loadComments(p).map((c) => [c.id, c]));
  const ctx = { comments, now: new Date(), minOccurrences: cfg.minOccurrences, minCodeFiles: cfg.minCodeFiles };
  file.rules = sortRules(file.rules.map((r) => (r.id === id ? recompute(r, ctx) : r)));
  saveRules(p, file);
  process.stdout.write(`${id}: ${file.rules.find((r) => r.id === id)!.status}\n`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.flags.version || args._[0] === "--version") {
    process.stdout.write(`${VERSION}\n`);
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

main().catch((err: unknown) => {
  process.stderr.write(formatError(err) + "\n");
  // 1 is reserved for "check found violations", so hooks can tell failures from findings.
  process.exit(2);
});
