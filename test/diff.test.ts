import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReviewContext, parseUnifiedDiff, rulesForFile, untrackedAsDiff } from "../src/diff.ts";
import type { Rule, RulesFile } from "../src/types.ts";

const DIFF = `diff --git a/src/api/users.ts b/src/api/users.ts
index 111..222 100644
--- a/src/api/users.ts
+++ b/src/api/users.ts
@@ -10,4 +10,5 @@ export function handler(req) {
   const a = 1;
-  const body = req.body;
+  const body = req.body as User;
+  save(body);
   return a;
diff --git a/old.ts b/new/name.ts
similarity index 90%
rename from old.ts
rename to new/name.ts
diff --git a/gone.ts b/gone.ts
deleted file mode 100644
--- a/gone.ts
+++ /dev/null
@@ -1,1 +0,0 @@
-x
diff --git a/img.png b/img.png
new file mode 100644
Binary files /dev/null and b/img.png differ
`;

function rule(id: string, globs: string[], status: Rule["status"] = "active", weight = 1): Rule {
  return {
    id,
    title: `Title ${id}`,
    description: `Desc ${id}`,
    globs,
    weight,
    occurrences: 3,
    reviewers: [{ login: "martin", count: 3 }],
    firstSeen: "2026-01-01",
    lastSeen: "2026-02-01",
    examples: [{ pr: 4, url: "https://x/4", reviewer: "martin", quote: "Use the schema" }],
    evidence: [{ id: "c_1", pr: 4, reviewer: "martin", date: "2026-01-01" }],
    status,
  };
}

const rulesFile: RulesFile = {
  version: 1,
  repo: "o/r",
  generatedAt: "",
  source: { prsScanned: 1, commentsKept: 1, lastMergedAt: null },
  rules: [rule("api-schema", ["src/api/**"], "active", 5), rule("py-only", ["**/*.py"]), rule("muted-one", ["**"], "muted")],
};

test("parses modified, renamed, deleted and binary files with new line numbers", () => {
  const files = parseUnifiedDiff(DIFF);
  assert.deepEqual(
    files.map((f) => [f.path, f.status, f.binary]),
    [
      ["src/api/users.ts", "modified", false],
      ["new/name.ts", "renamed", false],
      ["gone.ts", "deleted", false],
      ["img.png", "added", true],
    ],
  );
  const added = files[0]!.hunks[0]!.lines.filter((l) => l.type === "+");
  assert.deepEqual(added.map((l) => l.newLine), [11, 12]);
  assert.equal(files[0]!.hunks[0]!.lines.at(-1)!.newLine, 13);
});

test("handles CRLF diffs", () => {
  const files = parseUnifiedDiff(DIFF.replace(/\n/g, "\r\n"));
  assert.equal(files[0]!.path, "src/api/users.ts");
  assert.equal(files[0]!.hunks[0]!.lines.filter((l) => l.type === "+").length, 2);
});

test("untracked files become all-added diffs", () => {
  const f = untrackedAsDiff("src\\api\\new.ts", "a\nb\n");
  assert.equal(f.path, "src/api/new.ts");
  assert.deepEqual(f.hunks[0]!.lines.map((l) => l.newLine), [1, 2]);
});

test("only active rules whose globs match are in scope", () => {
  assert.deepEqual(rulesForFile("src/api/users.ts", rulesFile.rules).map((r) => r.id), ["api-schema"]);
  assert.deepEqual(rulesForFile("tools/x.py", rulesFile.rules).map((r) => r.id), ["py-only"]);
  assert.deepEqual(rulesForFile("README.md", rulesFile.rules), []);
});

test("review context lists rules, line-numbered changes and clean files", () => {
  const files = [...parseUnifiedDiff(DIFF), untrackedAsDiff("docs/x.md", "hello\n")];
  const ctx = buildReviewContext(files, rulesFile, { description: "test" });
  assert.match(ctx, /### R1 `api-schema`/);
  assert.match(ctx, /### src\/api\/users\.ts \(modified; rules: R1\)/);
  assert.match(ctx, /\s+11 \+  const body = req\.body as User;/);
  assert.match(ctx, /no applicable rules[\s\S]*docs\/x\.md/);
  assert.doesNotMatch(ctx, /muted-one/);
  assert.doesNotMatch(ctx, /gone\.ts \(/);
});

test("no changes and no matching rules are explicit", () => {
  assert.match(buildReviewContext([], rulesFile, { description: "t" }), /^NO_CHANGES/);
  assert.match(buildReviewContext([untrackedAsDiff("README.md", "x\n")], rulesFile, { description: "t" }), /NO_MATCHING_RULES/);
});

test("persona needs known review history", () => {
  const files = parseUnifiedDiff(DIFF);
  assert.match(buildReviewContext(files, rulesFile, { description: "t", persona: "martin", comments: [] }), /Reviewer voice: @martin/);
  assert.throws(
    () => buildReviewContext(files, rulesFile, { description: "t", persona: "nobody", comments: [] }),
    (e: { message: string; hint?: string }) => /No review history for @nobody/.test(e.message) && /Known reviewers: martin/.test(e.hint ?? ""),
  );
});
