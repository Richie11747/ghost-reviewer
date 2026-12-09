import { test } from "node:test";
import assert from "node:assert/strict";
import { applyOps, batchCommentIds, computeWeight, slugify, titleSimilarity, validateClusterFile } from "../src/merge.ts";
import { emptyRules } from "../src/store.ts";
import type { ClusterOp, ReviewComment } from "../src/types.ts";

const NOW = new Date("2026-12-01T00:00:00Z");

function comment(id: string, author: string, date: string, extra: Partial<ReviewComment> = {}): ReviewComment {
  return {
    id,
    kind: "inline",
    pr: Number(id.replace(/\D/g, "")) || 1,
    prTitle: "t",
    prAuthor: "alice",
    author,
    authorType: "User",
    body: `Please validate the request body with the schema (${id}).`,
    url: `https://github.com/o/r/pull/1#discussion_${id}`,
    createdAt: `${date}T10:00:00Z`,
    path: "src/api/users.ts",
    ...extra,
  };
}

const comments = new Map(
  [
    comment("c_1", "martin", "2026-11-01"),
    comment("c_2", "martin", "2026-10-01"),
    comment("c_3", "eva", "2026-09-01"),
    comment("c_4", "eva", "2026-11-20", { path: "src/api/orders.ts" }),
    comment("c_5", "martin", "2026-11-21", { path: "docs/readme.md" }),
  ].map((c) => [c.id, c]),
);
const ctx = { comments, now: NOW, minOccurrences: 2 };

const createValidate: ClusterOp = {
  op: "create",
  id: "api-validate-input",
  title: "Validate request bodies with a schema",
  description: "Parse every request body with a schema before use.",
  commentIds: ["c_1", "c_2"],
  code: { bad: "const b = req.body as User", good: "const b = UserSchema.parse(req.body)" },
};

test("create derives every number from evidence", () => {
  const { file, report } = applyOps(emptyRules("o/r"), [createValidate], ctx);
  assert.deepEqual(report.created, ["api-validate-input"]);
  const r = file.rules[0]!;
  assert.equal(r.occurrences, 2);
  assert.equal(r.status, "active");
  assert.deepEqual(r.reviewers, [{ login: "martin", count: 2 }]);
  assert.equal(r.firstSeen, "2026-10-01");
  assert.equal(r.lastSeen, "2026-11-01");
  assert.deepEqual(r.globs, ["src/api/**/*.ts"]);
  assert.ok(r.weight > 0);
  assert.equal(r.examples.length, 2);
});

test("re-applying the same ops is idempotent", () => {
  const once = applyOps(emptyRules("o/r"), [createValidate], ctx).file;
  const twice = applyOps(once, [createValidate], ctx).file;
  assert.equal(twice.rules.length, 1);
  assert.equal(twice.rules[0]!.occurrences, 2);
  assert.deepEqual(twice.rules[0]!.evidence.map((e) => e.id), ["c_2", "c_1"]);
});

test("incremental update adds evidence and reviewers without duplicates", () => {
  const first = applyOps(emptyRules("o/r"), [createValidate], ctx).file;
  const { file, report } = applyOps(first, [{ op: "update", id: "api-validate-input", commentIds: ["c_2", "c_3", "c_4"] }], ctx);
  assert.deepEqual(report.updated, ["api-validate-input"]);
  const r = file.rules[0]!;
  assert.equal(r.occurrences, 4);
  assert.deepEqual(r.reviewers, [{ login: "eva", count: 2 }, { login: "martin", count: 2 }]);
});

test("create with an existing id or a near-identical title merges instead of duplicating", () => {
  const first = applyOps(emptyRules("o/r"), [createValidate], ctx).file;
  const sameId = applyOps(first, [{ ...createValidate, commentIds: ["c_3"] }], ctx);
  assert.equal(sameId.file.rules.length, 1);
  const similar = applyOps(
    first,
    [{ op: "create", id: "validate-request-body-schema", title: "Validate request body with schema", description: "x", commentIds: ["c_4"] }],
    ctx,
  );
  assert.equal(similar.file.rules.length, 1);
  assert.deepEqual(similar.report.dedupedIntoExisting, [{ proposed: "validate-request-body-schema", into: "api-validate-input" }]);
  assert.equal(similar.file.rules[0]!.occurrences, 3);
});

test("distinct themes stay separate; single-comment themes are candidates", () => {
  const { file } = applyOps(
    emptyRules("o/r"),
    [createValidate, { op: "create", id: "docs-oxford-comma", title: "Use the Oxford comma in docs", description: "Style.", commentIds: ["c_5"] }],
    ctx,
  );
  assert.equal(file.rules.length, 2);
  assert.equal(file.rules[0]!.status, "active");
  assert.equal(file.rules[1]!.status, "candidate");
  assert.deepEqual(file.rules[1]!.globs, ["docs/**/*.md"]);
});

test("many comments in a single PR do not make a rule active", () => {
  const samePr = new Map([...comments.values()].map((c) => [c.id, { ...c, pr: 7 }]));
  const { file } = applyOps(emptyRules("o/r"), [{ ...createValidate, commentIds: ["c_1", "c_2", "c_3"] }], { ...ctx, comments: samePr });
  assert.equal(file.rules[0]!.occurrences, 3);
  assert.equal(file.rules[0]!.status, "candidate");
});

test("muted rules stay muted through updates", () => {
  const first = applyOps(emptyRules("o/r"), [createValidate], ctx).file;
  first.rules[0]!.status = "muted";
  const { file } = applyOps(first, [{ op: "update", id: "api-validate-input", commentIds: ["c_3"] }], ctx);
  assert.equal(file.rules[0]!.status, "muted");
});

test("unknown comment ids are reported, not trusted", () => {
  const { file, report } = applyOps(emptyRules("o/r"), [{ ...createValidate, commentIds: ["c_999"] }], ctx);
  assert.equal(file.rules.length, 0);
  assert.deepEqual(report.unknownCommentIds, ["c_999"]);
  assert.equal(report.skipped.length, 1);
});

test("update for an unknown id without a title is skipped", () => {
  const { file, report } = applyOps(emptyRules("o/r"), [{ op: "update", id: "nope", commentIds: ["c_1"] }], ctx);
  assert.equal(file.rules.length, 0);
  assert.equal(report.skipped[0]!.id, "nope");
});

test("weight favours recent comments from several reviewers", () => {
  const recentTwo = computeWeight([{ id: "a", pr: 1, reviewer: "x", date: "2026-11-30" }, { id: "b", pr: 2, reviewer: "y", date: "2026-11-30" }], NOW);
  const oldOne = computeWeight([{ id: "a", pr: 1, reviewer: "x", date: "2025-06-01" }, { id: "b", pr: 2, reviewer: "x", date: "2025-06-01" }], NOW);
  assert.ok(recentTwo > oldOne);
});

test("validation gives precise errors", () => {
  assert.throws(() => validateClusterFile({}), /missing "ops"/);
  assert.throws(() => validateClusterFile({ ops: [{ op: "create", id: "x", commentIds: [] }] }), /needs "title"/);
  assert.throws(() => validateClusterFile({ ops: [{ op: "delete", id: "x", commentIds: [] }] }), /must be "create" or "update"/);
});

test("helpers", () => {
  assert.equal(slugify("Use `zod` for API input!"), "use-zod-for-api-input");
  assert.ok(titleSimilarity("Validate request bodies", "Always validate the request body") >= 0.6);
  assert.ok(titleSimilarity("Validate request bodies", "Prefer early returns") < 0.2);
  assert.deepEqual(batchCommentIds("# h\n\n[c_1] PR#1 @a x\n  body [c_9]\n\n[r_22] PR#2 @b"), ["c_1", "r_22"]);
});
