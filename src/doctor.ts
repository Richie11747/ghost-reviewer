import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hookStatus } from "./enforce.ts";
import { GhostError } from "./errors.ts";
import { VERSION } from "./version.ts";
import { run } from "./exec.ts";
import { detectRepo } from "./github.ts";
import { paths, readJsonl } from "./store.ts";
import type { FetchState, RulesFile } from "./types.ts";

/** `ghost doctor`: checks everything ghost-reviewer depends on and says how to fix what's broken. */

export type CheckStatus = "ok" | "warn" | "fail";

export interface Check {
  name: string;
  status: CheckStatus;
  detail: string;
  fix?: string;
}

const ICON: Record<CheckStatus, string> = { ok: "✅", warn: "⚠️", fail: "❌" };

export function renderDoctor(checks: readonly Check[]): string {
  const fails = checks.filter((c) => c.status === "fail").length;
  const warns = checks.filter((c) => c.status === "warn").length;
  const lines = [
    "# ghost doctor",
    "",
    fails ? `**${fails} problem${fails === 1 ? "" : "s"}** must be fixed${warns ? `, ${warns} warning${warns === 1 ? "" : "s"}` : ""}.` : warns ? `Ready, with ${warns} warning${warns === 1 ? "" : "s"}.` : "**All good.** ghost-reviewer is fully operational.",
    "",
    "| | Check | Result |",
    "|---|---|---|",
    ...checks.map((c) => `| ${ICON[c.status]} | ${c.name} | ${c.detail.replace(/\|/g, "\\|")} |`),
  ];
  const fixes = checks.filter((c) => c.status !== "ok" && c.fix);
  if (fixes.length) {
    lines.push("", "## How to fix", "");
    for (const c of fixes) lines.push(`- **${c.name}:** ${c.fix}`);
  }
  return lines.join("\n") + "\n";
}

async function tool(cmd: string, args: string[], cwd?: string): Promise<{ ok: boolean; out: string; err: string }> {
  try {
    const r = await run(cmd, args, { cwd });
    return { ok: r.code === 0, out: r.stdout.trim(), err: r.stderr.trim() };
  } catch (e) {
    return { ok: false, out: "", err: e instanceof GhostError ? "not installed" : String(e) };
  }
}

function hookScript(): string | null {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const candidate = join(here, "hook.mjs");
    return existsSync(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

async function timeHook(root: string, sample: string): Promise<number | null> {
  const script = hookScript();
  if (!script) return null;
  const input = JSON.stringify({ session_id: `doctor-${Date.now()}`, cwd: root, tool_name: "Edit", tool_input: { file_path: join(root, sample) } });
  const times: number[] = [];
  for (let i = 0; i < 3; i++) {
    const t = process.hrtime.bigint();
    const r = await run(process.execPath, [script], { cwd: root, input: input.replace("doctor-", `doctor-${i}-`) });
    if (r.code !== 0) return null;
    times.push(Number(process.hrtime.bigint() - t) / 1e6);
  }
  return Math.min(...times);
}

const NOTE = " Only needed to learn from PR reviews; `/ghost:learn --from-code` works without it.";

export async function runDoctor(cwd: string): Promise<Check[]> {
  const checks: Check[] = [];

  const major = Number(process.versions.node.split(".")[0]);
  checks.push(
    major >= 18
      ? { name: "Node.js", status: "ok", detail: `v${process.versions.node}` }
      : { name: "Node.js", status: "fail", detail: `v${process.versions.node}`, fix: "Install Node.js 18 or newer from https://nodejs.org." },
  );

  const git = await tool("git", ["--version"]);
  checks.push(git.ok ? { name: "git", status: "ok", detail: git.out.replace(/^git version /, "") } : { name: "git", status: "fail", detail: "not found", fix: "Install git from https://git-scm.com." });

  const gh = await tool("gh", ["--version"]);
  checks.push(
    gh.ok
      ? { name: "GitHub CLI", status: "ok", detail: gh.out.split("\n")[0]!.replace(/^gh version /, "") }
      : { name: "GitHub CLI", status: "warn", detail: "not found", fix: `Install gh from https://cli.github.com, then run \`gh auth login\`.${NOTE}` },
  );
  if (gh.ok) {
    const auth = await tool("gh", ["auth", "status"]);
    const text = `${auth.out}\n${auth.err}`;
    const account = text.match(/account (\S+)/)?.[1];
    checks.push(
      auth.ok
        ? { name: "GitHub login", status: "ok", detail: account ? `logged in as ${account}` : "logged in" }
        : { name: "GitHub login", status: "warn", detail: "not logged in", fix: `Run \`gh auth login\`.${NOTE}` },
    );
    if (auth.ok) {
      const rl = await tool("gh", ["api", "rate_limit", "--jq", ".resources.graphql | \"\\(.remaining)/\\(.limit)\""]);
      const [remaining] = rl.out.split("/").map(Number);
      checks.push(
        !rl.ok
          ? { name: "GitHub API", status: "warn", detail: "unreachable", fix: `Check your network or proxy; \`gh api rate_limit\` must work.${NOTE}` }
          : remaining! < 200
            ? { name: "GitHub API", status: "warn", detail: `GraphQL quota low: ${rl.out}`, fix: "Wait for the hourly reset before /ghost:learn." }
            : { name: "GitHub API", status: "ok", detail: `GraphQL quota ${rl.out}` },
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
  if (existsSync(p.config)) {
    try {
      JSON.parse(readFileSync(p.config, "utf8"));
      checks.push({ name: "config.json", status: "ok", detail: "valid" });
    } catch (e) {
      checks.push({ name: "config.json", status: "fail", detail: `invalid JSON: ${(e as Error).message}`, fix: `Fix or delete ${p.config}.` });
    }
  }

  let rules: RulesFile | null = null;
  if (!existsSync(p.rulesJson)) {
    checks.push({ name: "Team rules", status: "warn", detail: "no rules learned yet", fix: "Run `/ghost:learn` (from PR reviews) or `/ghost:learn --from-code` (from the code itself)." });
  } else {
    try {
      rules = JSON.parse(readFileSync(p.rulesJson, "utf8")) as RulesFile;
      const active = rules.rules.filter((r) => r.status === "active").length;
      const candidates = rules.rules.filter((r) => r.status === "candidate").length;
      const ageDays = Math.floor((Date.now() - Date.parse(rules.generatedAt)) / 86_400_000);
      const detail = `${active} active, ${candidates} candidates, learned ${ageDays} day${ageDays === 1 ? "" : "s"} ago from ${rules.source.prsScanned} PRs`;
      if (active === 0) checks.push({ name: "Team rules", status: "warn", detail, fix: "No recurring rules yet: scan more history with `/ghost:learn --prs 500`, or learn from the code with `/ghost:learn --from-code`." });
      else if (ageDays > 60) checks.push({ name: "Team rules", status: "warn", detail, fix: "Rules are getting old: run `/ghost:learn` to add recent PRs." });
      else checks.push({ name: "Team rules", status: "ok", detail });
    } catch (e) {
      checks.push({ name: "Team rules", status: "fail", detail: `rules.json is invalid: ${(e as Error).message}`, fix: "Restore it from git or re-run `/ghost:learn --full`." });
    }
  }

  const pending = readJsonl(p.pending).length;
  if (pending) {
    checks.push({ name: "Learning queue", status: "warn", detail: `${pending} fetched comments not clustered yet`, fix: "A previous /ghost:learn was interrupted. Run `/ghost:learn` to finish it." });
  } else if (existsSync(p.state)) {
    const state = JSON.parse(readFileSync(p.state, "utf8")) as FetchState;
    checks.push({ name: "Learning queue", status: "ok", detail: `empty; last fetch ${state.fetchedAt?.slice(0, 10) ?? "never"}` });
  }

  if (!existsSync(join(p.dir, ".gitignore")) && existsSync(p.cache)) {
    checks.push({ name: "Cache privacy", status: "warn", detail: ".claude/ghost/cache is not git-ignored", fix: 'Add "cache/" to .claude/ghost/.gitignore so raw comments are never committed.' });
  }

  if (rules && rules.rules.length) {
    const live = rules.rules.filter((r) => r.status === "active" && r.check);
    const blocking = live.filter((r) => r.check!.severity === "error").length;
    checks.push(
      live.length
        ? { name: "Automatic checks", status: "ok", detail: `${blocking} enforced, ${live.length - blocking} advisory` }
        : { name: "Automatic checks", status: "warn", detail: "no rule has a machine check yet", fix: "Run `/ghost:learn --from-code`: Claude proposes regex checks, ghost measures them against your code." },
    );
    try {
      const hook = await hookStatus(root);
      if (!hook.installed) {
        checks.push({ name: "Push protection", status: blocking ? "warn" : "ok", detail: "pre-push hook not installed", fix: blocking ? "Run `/ghost:enforce install` so pushes are checked." : undefined });
      } else if (!hook.current) {
        checks.push({ name: "Push protection", status: "warn", detail: `pre-push hook v${hook.version ?? "?"} (plugin is v${VERSION})`, fix: "Run `/ghost:enforce install` again to upgrade it." });
      } else {
        checks.push({ name: "Push protection", status: "ok", detail: `pre-push hook v${hook.version}${hook.chained ? " (+ your previous hook)" : ""}` });
      }
    } catch {
      // not fatal for doctor
    }
    const active = rules.rules.find((r) => r.status === "active");
    const sample = active?.evidence.find((e) => e.path)?.path ?? active?.codeEvidence?.[0]?.path ?? "src/index.ts";
    const ms = await timeHook(root, sample);
    if (ms === null) checks.push({ name: "Edit hook", status: "warn", detail: "could not run dist/hook.mjs", fix: "Reinstall the plugin: `/plugin install ghost@ghost-reviewer`." });
    else checks.push({ name: "Edit hook", status: ms < 200 ? "ok" : "warn", detail: `${Math.round(ms)} ms per edit (incl. Node startup)`, fix: ms < 200 ? undefined : "Large rules.json? Mute rarely useful rules with `/ghost:rules mute <id>`." });
  }
  return checks;
}
