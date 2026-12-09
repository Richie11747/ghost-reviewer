import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyNoise, filterComments, isBot } from "../src/filter.ts";
import type { ReviewComment } from "../src/types.ts";

function c(body: string, extra: Partial<ReviewComment> = {}): ReviewComment {
  return {
    id: "c_1",
    kind: "inline",
    pr: 1,
    prTitle: "t",
    prAuthor: "alice",
    author: "martin",
    authorType: "User",
    body,
    url: "https://example.com",
    createdAt: "2026-01-01T00:00:00Z",
    path: "src/api/user.ts",
    ...extra,
  };
}

test("drops approval chit-chat", () => {
  for (const body of ["LGTM", "lgtm!", "Looks good to me 👍", "Thanks!", "Thank you so much", "Nice catch", ":+1:", "🎉", "Done.", "LGTM, thanks!"]) {
    const reason = classifyNoise(c(body));
    assert.ok(reason === "chit-chat" || reason === "empty", `${body} -> ${String(reason)}`);
  }
});

test("keeps real review feedback", () => {
  for (const body of [
    "Please validate the request body with the zod schema before using it.",
    "nit: we always use early returns here instead of nested ifs",
    "Can we avoid `any` here?",
    "LGTM, but please add a test for the empty list case.",
  ]) {
    assert.equal(classifyNoise(c(body)), null, body);
  }
});

test("keeps suggestion blocks even without prose", () => {
  assert.equal(classifyNoise(c("```suggestion\nconst x = parse(body);\n```")), null);
});

test("drops bots", () => {
  assert.equal(classifyNoise(c("Coverage decreased by 2%", { author: "codecov[bot]", authorType: "Bot" })), "bot");
  assert.equal(classifyNoise(c("Please rebase this branch onto main", { author: "renovate" })), "bot");
  assert.equal(classifyNoise(c("Please rebase this branch onto main", { author: "acme-ci-bot" })), "bot");
  assert.ok(isBot("dependabot[bot]", "User"));
  assert.ok(!isBot("abbot", "User"));
  assert.ok(!isBot("robert", "User"));
});

test("drops replies by the PR author", () => {
  assert.equal(classifyNoise(c("I changed it to use the schema as you suggested", { author: "Alice" })), "pr-author");
});

test("drops deleted users, ignored authors and commands", () => {
  assert.equal(classifyNoise(c("Please validate input here", { author: "" })), "deleted-user");
  assert.equal(classifyNoise(c("Please validate input here", { author: "ghost" })), "deleted-user");
  assert.equal(classifyNoise(c("Please validate input here"), { ignoreAuthors: ["MARTIN"] }), "ignored-author");
  assert.equal(classifyNoise(c("/retest")), "command");
  assert.equal(classifyNoise(c("@dependabot rebase")), "command");
});

test("drops quote-only and too-short comments", () => {
  assert.equal(classifyNoise(c("> some quoted text\n")), "empty");
  assert.equal(classifyNoise(c("why?")), "too-short");
});

test("respects include/exclude globs", () => {
  assert.equal(classifyNoise(c("Please regenerate the lockfile properly", { path: "package-lock.json" }), { exclude: ["**/package-lock.json"] }), "excluded-path");
  assert.equal(classifyNoise(c("Please use the shared logger here", { path: "docs/a.md" }), { include: ["src/**"] }), "excluded-path");
  assert.equal(classifyNoise(c("Please use the shared logger here")), null);
});

test("filterComments counts drop reasons", () => {
  const res = filterComments([c("LGTM"), c("Please add a regression test for this bug."), c("x", { author: "bot[bot]" })]);
  assert.equal(res.kept.length, 1);
  assert.deepEqual(res.dropped, { "chit-chat": 1, bot: 1 });
});
