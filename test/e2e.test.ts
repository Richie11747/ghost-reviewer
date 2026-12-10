import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RulesFile } from "../src/types.ts";

/** The real thing: the built CLI, a real pre-push hook and a real `git push` to a local remote. */

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "cli.mjs");

function sh(cwd: string, cmd: string, args: string[], env: Record<string, string> = {}) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", env: { ...process.env, ...env } });
  return { code: r.status ?? -1, out: `${r.stdout}${r.stderr}` };
}

function git(cwd: string, ...args: string[]) {
  return sh(cwd, "git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", "-c", "core.autocrlf=false", ...args]);
}

function write(root: string, path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

test("pre-push hook blocks a push that breaks an enforced rule and lets the fix through", { skip: !existsSync(CLI) && "dist/cli.mjs not built" }, () => {
  const base = mkdtempSync(join(tmpdir(), "ghost-e2e-"));
  const remote = join(base, "remote.git");
  const root = join(base, "work");
  mkdirSync(root);
  assert.equal(git(base, "init", "-q", "--bare", remote).code, 0);
  git(root, "init", "-q");
  const rules: RulesFile = {
    version: 1,
    repo: "o/r",
    generatedAt: "",
    source: { prsScanned: 0, commentsKept: 0, lastMergedAt: null },
    rules: [
      {
        id: "no-console-log",
        title: "Use the logger instead of console.log",
        description: "d",
        globs: ["src/**/*.ts"],
        weight: 1,
        occurrences: 0,
        reviewers: [],
        firstSeen: "",
        lastSeen: "",
        examples: [],
        evidence: [],
        check: { forbid: "\\bconsole\\.log\\(", message: "Use log.info(...) from src/log.ts.", severity: "error" },
        status: "active",
      },
    ],
  };
  write(root, ".claude/ghost/rules.json", JSON.stringify(rules, null, 2));
  write(root, "src/app.ts", "console.log('legacy code is never blocked');\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "init");
  git(root, "remote", "add", "origin", remote);
  assert.equal(git(root, "push", "-q", "origin", "main").code, 0);

  const install = sh(root, process.execPath, [CLI, "install-hook"]);
  assert.equal(install.code, 0, install.out);
  assert.match(install.out, /1 blocking and 0 advisory/);

  git(root, "checkout", "-qb", "feature");
  write(root, "src/new.ts", "export function f() {\n  console.log('debug');\n}\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "debug");
  const blocked = git(root, "push", "origin", "feature");
  assert.notEqual(blocked.code, 0, blocked.out);
  assert.match(blocked.out, /src\/new\.ts\n\s+2\s+error\s+Use log\.info\(\.\.\.\) from src\/log\.ts\.\s+\[no-console-log\]/);

  const skipped = git(root, "push", "-q", "origin", "feature:skipped"); // still blocked: same commits
  assert.notEqual(skipped.code, 0);
  assert.equal(sh(root, "git", ["push", "-q", "origin", "feature:skipped"], { GHOST_SKIP: "1" }).code, 0);

  write(root, "src/new.ts", "import { log } from './log';\n\nexport function f() {\n  log.info('debug');\n}\n");
  git(root, "commit", "-qam", "use logger");
  const ok = git(root, "push", "origin", "feature");
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /✓ 1 changed file pass 1 team rule check/);

  assert.match(sh(root, process.execPath, [CLI, "uninstall-hook"]).out, /Removed/);
});

test("check exit codes: 0 clean, 1 violations, 2 ghost error", { skip: !existsSync(CLI) && "dist/cli.mjs not built" }, () => {
  const outside = mkdtempSync(join(tmpdir(), "ghost-e2e-"));
  assert.equal(sh(outside, process.execPath, [CLI, "check"]).code, 2);
  assert.equal(sh(outside, process.execPath, [CLI, "--version"]).code, 0);
});
