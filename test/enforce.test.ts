import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { hookStatus, installHook, prePushScript, runCheck, uninstallHook } from "../src/enforce.ts";
import { runHook } from "../src/hook.ts";
import type { Rule, RulesFile } from "../src/types.ts";
import { VERSION } from "../src/version.ts";

function rule(id: string, check: Rule["check"], globs: string[]): Rule {
  return { id, title: `Title ${id}`, description: "d", globs, weight: 1, occurrences: 0, reviewers: [], firstSeen: "", lastSeen: "", examples: [], evidence: [], check, status: "active" };
}

const RULES = [
  rule("no-print", { forbid: "^\\s*print\\(", message: "Use the logger.", severity: "error" }, ["src/**/*.py"]),
  rule("future-annotations", { require: "^from __future__ import annotations$", severity: "error" }, ["src/**/*.py"]),
  rule("no-todo", { forbid: "TODO", severity: "warning" }, ["**"]),
];

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" });
}

function write(root: string, path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), "ghost-enforce-"));
  git(root, "init", "-q");
  const file: RulesFile = { version: 1, repo: "o/r", generatedAt: "", source: { prsScanned: 0, commentsKept: 0, lastMergedAt: null }, rules: RULES };
  write(root, ".claude/ghost/rules.json", JSON.stringify(file));
  write(root, "src/old.py", "from __future__ import annotations\nprint('legacy is fine')\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "init");
  return root;
}

test("working tree: only what the branch adds is checked, untracked files included", async () => {
  const root = repo();
  git(root, "checkout", "-qb", "feature");
  write(root, "src/old.py", "from __future__ import annotations\nprint('legacy is fine')\nprint('new')  # TODO\n");
  write(root, "src/new.py", "x = 1\n");
  const r = await runCheck(root, { kind: "working", base: "main" });
  assert.deepEqual(
    r.violations.map((v) => `${v.path}:${v.line} ${v.ruleId} ${v.severity}`),
    ["src/new.py:1 future-annotations error", "src/old.py:3 no-print error", "src/old.py:3 no-todo warning"],
  );
  assert.deepEqual(r.summary, { files: 2, rulesWithChecks: 3, errors: 2, warnings: 1 });
});

test("staged, commit ranges and pushes", async () => {
  const root = repo();
  write(root, "src/a.py", "from __future__ import annotations\nprint(1)\n");
  git(root, "add", "src/a.py");
  const staged = await runCheck(root, { kind: "staged" });
  assert.deepEqual(staged.violations.map((v) => `${v.path}:${v.line}`), ["src/a.py:2"]);

  const base = git(root, "rev-parse", "HEAD").trim();
  git(root, "commit", "-qm", "a");
  const head = git(root, "rev-parse", "HEAD").trim();
  const range = await runCheck(root, { kind: "range", from: base, to: head });
  assert.equal(range.summary.errors, 1);

  // Updating an existing remote branch: only the new commits.
  const push = await runCheck(root, { kind: "pre-push", stdin: `refs/heads/main ${head} refs/heads/main ${base}\n` });
  assert.deepEqual(push.violations.map((v) => v.ruleId), ["no-print"]);
  // Deleting a remote branch: nothing to check.
  const del = await runCheck(root, { kind: "pre-push", stdin: `(delete) ${"0".repeat(40)} refs/heads/x ${head}\n` });
  assert.equal(del.summary.files, 0);
  // A first push with no remotes and nothing to compare against never blocks on existing code.
  const same = await runCheck(root, { kind: "pre-push", stdin: `refs/heads/main ${head} refs/heads/main ${"0".repeat(40)}\n` });
  assert.equal(same.summary.files, 0);
  git(root, "checkout", "-qb", "feature");
  write(root, "src/b.py", "from __future__ import annotations\nprint(2)\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "b");
  const tip = git(root, "rev-parse", "HEAD").trim();
  const fresh = await runCheck(root, { kind: "pre-push", stdin: `refs/heads/feature ${tip} refs/heads/feature ${"0".repeat(40)}\n` });
  assert.deepEqual(fresh.violations.map((v) => `${v.path}:${v.line}`), ["src/b.py:2"]);

  // With remotes: only commits no remote has yet, whatever the base branch is called.
  const remote = mkdtempSync(join(tmpdir(), "ghost-remote-"));
  git(remote, "init", "-q", "--bare");
  git(root, "remote", "add", "origin", remote);
  git(root, "push", "-q", "origin", "main");
  git(root, "fetch", "-q", "origin");
  const viaRemotes = await runCheck(root, { kind: "pre-push", stdin: `refs/heads/feature ${tip} refs/heads/feature ${"0".repeat(40)}\n` });
  assert.deepEqual(viaRemotes.violations.map((v) => `${v.path}:${v.line}`), ["src/b.py:2"]);
});

test("no rules or no checks: passes quietly", async () => {
  const root = mkdtempSync(join(tmpdir(), "ghost-enforce-"));
  git(root, "init", "-q");
  const r = await runCheck(root, { kind: "staged" });
  assert.deepEqual(r.summary, { files: 0, rulesWithChecks: 0, errors: 0, warnings: 0 });
});

test("pre-push hook: install, chain a foreign hook only with --force, uninstall restores it", async () => {
  const root = repo();
  const bundle = join(root, "fake-cli.mjs");
  writeFileSync(bundle, "// cli\n");
  const hooks = join(root, ".git", "hooks");
  mkdirSync(hooks, { recursive: true });
  writeFileSync(join(hooks, "pre-push"), "#!/bin/sh\necho mine\n");

  await assert.rejects(installHook(root, bundle), /already exists/);
  const st = await installHook(root, bundle, true);
  assert.deepEqual([st.installed, st.version, st.current, st.chained, st.foreign], [true, VERSION, true, true, false]);
  assert.equal(readFileSync(join(hooks, "pre-push"), "utf8"), prePushScript(VERSION));
  assert.equal(readFileSync(join(hooks, "ghost-reviewer.mjs"), "utf8"), "// cli\n");

  // Re-installing (upgrade) is idempotent and keeps the chained hook.
  assert.equal((await installHook(root, bundle)).chained, true);

  assert.deepEqual(await uninstallHook(root), { removed: true, restored: true });
  assert.equal(readFileSync(join(hooks, "pre-push"), "utf8"), "#!/bin/sh\necho mine\n");
  assert.ok(!existsSync(join(hooks, "ghost-reviewer.mjs")));
  assert.deepEqual(await uninstallHook(root), { removed: false, restored: false });
  assert.equal((await hookStatus(root)).foreign, true);
});

test("the hook script skips safely and only blocks on exit 1", () => {
  const s = prePushScript("9.9.9");
  assert.match(s, /^#!\/bin\/sh\n# ghost-reviewer pre-push hook v9\.9\.9\n/);
  assert.match(s, /GHOST_SKIP/);
  assert.match(s, /command -v node/);
  assert.match(s, /\[ \$status -eq 1 \] && exit 1/);
  assert.match(s, /exit 0\n$/);
});

// --- Claude Code post-edit hook --------------------------------------------------------------

test("post-edit hook sends enforced violations back to Claude, advisory ones as context", () => {
  const root = repo();
  const stateDir = mkdtempSync(join(tmpdir(), "ghost-state-"));
  const env = { projectDir: root, stateDir };
  const file = join(root, "src", "svc.py");

  // Before writing a new file, the pre-edit hook remembers that it is new.
  runHook({ session_id: "s1", cwd: root, hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { file_path: file } }, env);
  writeFileSync(file, "import os\n\nprint(os.sep)\n");
  const out = JSON.parse(runHook({ session_id: "s1", cwd: root, hook_event_name: "PostToolUse", tool_name: "Write", tool_input: { file_path: file, content: "import os\n\nprint(os.sep)\n" } }, env)!);
  assert.equal(out.decision, "block");
  assert.match(out.reason, /src\/svc\.py:3 \[no-print\] Use the logger\./);
  assert.match(out.reason, /src\/svc\.py:1 \[future-annotations\]/);
  assert.match(out.reason, /ghost-ignore: <rule-id>/);

  // An Edit on an existing file: only the new text is checked, at its real line number.
  writeFileSync(file, "from __future__ import annotations\nimport os\n# TODO later\nlog(os.sep)\n");
  const edit = JSON.parse(runHook({ session_id: "s2", cwd: root, hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: { file_path: file, new_string: "# TODO later" } }, env)!);
  assert.equal(edit.decision, undefined);
  assert.match(edit.hookSpecificOutput.additionalContext, /src\/svc\.py:3 \[no-todo\]/);

  // Clean edits say nothing.
  assert.equal(runHook({ session_id: "s3", cwd: root, hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: { file_path: file, new_string: "log(os.sep)" } }, env), null);
});
