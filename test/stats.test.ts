import { test } from "node:test";
import assert from "node:assert/strict";
import { activityBuckets, bar, renderStats, sparkline, trendOf } from "../src/stats.ts";
import type { EvidenceRef, Rule, RulesFile } from "../src/types.ts";

function ev(id: string, pr: number, reviewer: string, date: string, path = "src/api/a.ts"): EvidenceRef {
  return { id, pr, reviewer, date, path };
}

function rule(id: string, evidence: EvidenceRef[]): Rule {
  const counts = new Map<string, number>();
  for (const e of evidence) counts.set(e.reviewer, (counts.get(e.reviewer) ?? 0) + 1);
  return {
    id,
    title: `Title ${id}`,
    description: "d",
    globs: ["src/**"],
    weight: evidence.length,
    occurrences: evidence.length,
    reviewers: [...counts].map(([login, count]) => ({ login, count })).sort((a, b) => b.count - a.count),
    firstSeen: evidence[0]!.date,
    lastSeen: evidence.at(-1)!.date,
    examples: [{ pr: evidence[0]!.pr, url: "https://x", reviewer: evidence[0]!.reviewer, quote: `quote ${id}` }],
    evidence,
    status: "active",
  };
}

const early = Array.from({ length: 6 }, (_, i) => ev(`a${i}`, i, i % 3 ? "martin" : "eva", `2026-0${1 + (i % 3)}-10`));
const late = Array.from({ length: 4 }, (_, i) => ev(`b${i}`, 10 + i, "eva", `2026-0${7 + (i % 2)}-10`, "docs/x.md"));
const rulesFile: RulesFile = {
  version: 1,
  repo: "acme/web",
  generatedAt: "2026-09-01T00:00:00Z",
  source: { prsScanned: 40, commentsKept: 20, lastMergedAt: null },
  rules: [rule("old-theme", early), rule("new-theme", late), { ...rule("muted", early), status: "muted" }],
};

test("bars and sparklines scale", () => {
  assert.equal(bar(10, 10, 4), "████");
  assert.equal(bar(0, 10), "");
  assert.equal(bar(1, 100, 4).length, 1);
  assert.equal(sparkline([0, 5, 10]), "▁▅█");
});

test("trend compares the two halves of the time span", () => {
  const dates = [...early, ...late].map((e) => e.date);
  assert.equal(trendOf(rulesFile.rules[1]!, dates), "new");
  assert.equal(trendOf(rulesFile.rules[0]!, dates), "fading");
});

test("renders all sections with correct numbers from rules.json alone", () => {
  const md = renderStats({ rules: rulesFile, comments: [], state: null });
  assert.match(md, /# 👻 What acme\/web reviewers keep saying/);
  assert.match(md, /\*\*40\*\* merged PRs · \*\*20\*\* human review comments from \*\*2\*\* reviewers/);
  assert.match(md, /\*\*2\*\* recurring team rules/);
  assert.match(md, /\| 1 \| \*\*Title old-theme\*\*/);
  assert.match(md, /↘ fading/);
  assert.match(md, /🆕 new/);
  assert.match(md, /\| @eva \| 6 \|/);
  assert.match(md, /Review comments per month/);
  assert.match(md, /2026-07/);
  assert.match(md, /Hotspots[\s\S]*`src\/api\/` \| 6/);
  assert.match(md, /quote old-theme/);
  assert.doesNotMatch(md, /Title muted/);
});

test("activity buckets adapt to the time span", () => {
  assert.equal(activityBuckets(["2026-01-05", "2026-03-01"]).unit, "month");
  const q = activityBuckets(["2024-01-05", "2024-02-01", "2025-11-30"]);
  assert.equal(q.unit, "quarter");
  assert.equal(q.buckets[0], "2024-Q1");
  assert.equal(q.counts[0], 2);
  assert.equal(q.buckets.length, 8);
  const y = activityBuckets(["2019-09-02", "2026-11-26"]);
  assert.deepEqual([y.unit, y.buckets.length, y.counts[0], y.counts.at(-1)], ["year", 8, 1, 1]);
});

test("handles a repo with no active rules", () => {
  const md = renderStats({ rules: { ...rulesFile, rules: [] }, comments: [], state: null });
  assert.match(md, /No recurring rules yet/);
});
