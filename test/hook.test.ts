import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pruneOldSessions, runHook, selectRules } from "../src/hook.ts";
import type { Rule, RulesFile } from "../src/types.ts";

function rule(id: string, globs: string[], weight: number, status: Rule["status"] = "active"): Rule {
  return {
    id,
    title: `Title ${id}`,
    description: `Do ${id}.`,
    globs,
    weight,
    occurrences: 4,
    reviewers: [{ login: "martin", count: 4 }],
    firstSeen: "2026-01-01",
    lastSeen: "2026-02-01",
    examples: [],
    code: { bad: "req.body as User", good: "UserSchema.parse(req.body)" },
    evidence: [
      { id: "c_1", pr: 1, reviewer: "martin", date: "2026-01-01" },
      { id: "c_2", pr: 2, reviewer: "martin", date: "2026-02-01" },
    ],
    status,
  };
}

function repo(rules: Rule[], config?: object): string {
  const root = mkdtempSync(join(tmpdir(), "ghost-hook-"));
  mkdirSync(join(root, ".claude", "ghost"), { recursive: true });
  const file: RulesFile = { version: 1, repo: "o/r", generatedAt: "", source: { prsScanned: 1, commentsKept: 1, lastMergedAt: null }, rules };
  writeFileSync(join(root, ".claude", "ghost", "rules.json"), JSON.stringify(file));
  if (config) writeFileSync(join(root, ".claude", "ghost", "config.json"), JSON.stringify(config));
  return root;
}

const rules = [
  rule("api-a", ["src/api/**"], 9),
  rule("api-b", ["src/api/**/*.ts"], 3),
  rule("py", ["**/*.py"], 50),
  rule("muted", ["**"], 99, "muted"),
  ...Array.from({ length: 8 }, (_, i) => rule(`all-${i}`, ["**"], 1 - i / 10)),
];

test("selectRules keeps active matching rules, by weight, capped", () => {
  assert.deepEqual(selectRules(rules, "src/api/users.ts", 3).map((r) => r.id), ["api-a", "api-b", "all-0"]);
  assert.equal(selectRules(rules, "src/api/users.ts", 5).length, 5);
});

test("injects matching rules as PreToolUse additionalContext", () => {
  const root = repo(rules);
  const out = runHook(
    { session_id: "s1", cwd: root, tool_name: "Edit", tool_input: { file_path: join(root, "src", "api", "users.ts") } },
    { projectDir: root, stateDir: join(root, "state") },
  );
  assert.ok(out);
  const parsed = JSON.parse(out) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
  assert.equal(parsed.hookSpecificOutput.hookEventName, "PreToolUse");
  const ctx = parsed.hookSpecificOutput.additionalContext;
  assert.match(ctx, /src\/api\/users\.ts/);
  assert.match(ctx, /1\. Title api-a/);
  assert.match(ctx, /4× in 2 PRs, mostly @martin/);
  assert.match(ctx, /Avoid `req\.body as User` → prefer `UserSchema\.parse\(req\.body\)`/);
  assert.doesNotMatch(ctx, /muted|Title py/);
  assert.equal((ctx.match(/^\d+\./gm) ?? []).length, 5);
});

test("only once per session and file", () => {
  const root = repo(rules);
  const input = { session_id: "s2", cwd: root, tool_name: "Write", tool_input: { file_path: join(root, "a.py") } };
  const env = { projectDir: root, stateDir: join(root, "state") };
  assert.ok(runHook(input, env));
  assert.equal(runHook(input, env), null);
  assert.ok(runHook({ ...input, session_id: "s3" }, env));
});

test("silent when nothing applies", () => {
  const root = repo([rule("api", ["src/api/**"], 1)]);
  const env = { projectDir: root, stateDir: join(root, "state") };
  assert.equal(runHook({ cwd: root, tool_input: { file_path: join(root, "README.md") } }, env), null);
  assert.equal(runHook({ cwd: root, tool_input: {} }, env), null);
  assert.equal(runHook({ cwd: root, tool_input: { file_path: join(root, ".claude", "ghost", "rules.json") } }, env), null);
  const noRules = mkdtempSync(join(tmpdir(), "ghost-none-"));
  assert.equal(runHook({ cwd: noRules, tool_input: { file_path: join(noRules, "src", "api", "x.ts") } }, { projectDir: noRules }), null);
});

test("prunes session state older than a week", () => {
  const dir = mkdtempSync(join(tmpdir(), "ghost-state-"));
  writeFileSync(join(dir, "old.json"), "{}");
  writeFileSync(join(dir, "new.json"), "{}");
  const twoWeeksAgo = new Date(Date.now() - 14 * 86_400_000);
  utimesSync(join(dir, "old.json"), twoWeeksAgo, twoWeeksAgo);
  pruneOldSessions(dir);
  assert.deepEqual(readdirSync(dir), ["new.json"]);
});

test("honours hookMaxRules and relative paths", () => {
  const root = repo(rules, { hookMaxRules: 2 });
  const out = runHook({ cwd: root, tool_input: { file_path: "src/api/x.ts" } }, { projectDir: root, stateDir: join(root, "state") });
  assert.equal((JSON.parse(out!).hookSpecificOutput.additionalContext.match(/^\d+\./gm) ?? []).length, 2);
});
