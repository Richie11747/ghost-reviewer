import { GhostError } from "./errors.ts";
import { cleanBody } from "./filter.ts";
import { deriveGlobs, normalizePath } from "./glob.ts";
import type { ClusterFile, ClusterOp, EvidenceRef, ReviewComment, Rule, RuleExample, RulesFile } from "./types.ts";

/**
 * Incremental, idempotent merge of Claude's clustering output into rules.json.
 *
 * Guarantees:
 *  - re-applying the same ops changes nothing (evidence is a set keyed by comment id);
 *  - `create` for a theme that already exists becomes an `update` (by id or by similar title);
 *  - every number in a rule is recomputed from its evidence, never trusted from the model.
 */

export const HALF_LIFE_DAYS = 180;
export const DUPLICATE_TITLE_SIMILARITY = 0.6;

export interface MergeContext {
  comments: ReadonlyMap<string, ReviewComment>;
  now: Date;
  minOccurrences: number;
}

export interface MergeReport {
  created: string[];
  updated: string[];
  dedupedIntoExisting: Array<{ proposed: string; into: string }>;
  unknownCommentIds: string[];
  skipped: Array<{ id: string; reason: string }>;
}

export function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60)
      .replace(/-+$/, "") || "rule"
  );
}

const STOP = new Set("a an the of to in on for with and or use using always never do dont don't not be is are should must prefer avoid".split(" "));

function tokens(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w && !STOP.has(w))
      .map((w) => (w.length > 4 && w.endsWith("ies") ? w.slice(0, -3) + "y" : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w)),
  );
}

/** Jaccard similarity of meaningful title words. */
export function titleSimilarity(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}

/** Validates the JSON Claude wrote. Errors are precise so Claude can fix and retry. */
export function validateClusterFile(data: unknown, source = "clusters"): ClusterFile {
  const fail = (msg: string): never => {
    throw new GhostError("bad-clusters", `${source}: ${msg}`, 'Expected {"ops":[{"op":"create"|"update","id":"kebab-id","commentIds":["c_1"],...}]}');
  };
  if (!data || typeof data !== "object" || !Array.isArray((data as ClusterFile).ops)) fail('missing "ops" array');
  const ops = (data as ClusterFile).ops;
  ops.forEach((op, i) => {
    const at = `ops[${i}]`;
    if (op.op !== "create" && op.op !== "update") fail(`${at}.op must be "create" or "update"`);
    if (typeof op.id !== "string" || !op.id.trim()) fail(`${at}.id must be a non-empty string`);
    if (!Array.isArray(op.commentIds) || op.commentIds.some((c) => typeof c !== "string")) fail(`${at}.commentIds must be an array of strings`);
    if (op.op === "create" && (typeof op.title !== "string" || typeof op.description !== "string")) {
      fail(`${at}: "create" needs "title" and "description"`);
    }
    if (op.globs !== undefined && (!Array.isArray(op.globs) || op.globs.some((g) => typeof g !== "string"))) fail(`${at}.globs must be an array of strings`);
    if (op.code !== undefined && (typeof op.code !== "object" || op.code === null)) fail(`${at}.code must be an object {bad, good}`);
  });
  return { ops };
}

function evidenceOf(c: ReviewComment): EvidenceRef {
  const ref: EvidenceRef = { id: c.id, pr: c.pr, reviewer: c.author, date: c.createdAt.slice(0, 10) };
  if (c.path) ref.path = c.path;
  return ref;
}

function uniqueId(base: string, taken: ReadonlySet<string>): string {
  let id = slugify(base);
  for (let n = 2; taken.has(id); n++) id = `${slugify(base)}-${n}`;
  return id;
}

function cleanGlobs(globs: readonly string[] | undefined): string[] {
  return [...new Set((globs ?? []).map((g) => normalizePath(g.trim())).filter(Boolean))];
}

function cleanCode(code: ClusterOp["code"]): Rule["code"] | undefined {
  if (!code) return undefined;
  const out: NonNullable<Rule["code"]> = {};
  if (typeof code.bad === "string" && code.bad.trim()) out.bad = code.bad.trim();
  if (typeof code.good === "string" && code.good.trim()) out.good = code.good.trim();
  return out.bad || out.good ? out : undefined;
}

export function applyOps(file: RulesFile, ops: readonly ClusterOp[], ctx: MergeContext): { file: RulesFile; report: MergeReport } {
  const report: MergeReport = { created: [], updated: [], dedupedIntoExisting: [], unknownCommentIds: [], skipped: [] };
  const rules = file.rules.map((r) => ({ ...r, evidence: [...r.evidence], globs: [...r.globs] }));
  const byId = new Map(rules.map((r) => [r.id, r]));

  for (const op of ops) {
    const evidence: EvidenceRef[] = [];
    for (const cid of op.commentIds) {
      const c = ctx.comments.get(cid);
      if (c) evidence.push(evidenceOf(c));
      else report.unknownCommentIds.push(cid);
    }
    if (!evidence.length) {
      report.skipped.push({ id: op.id, reason: "no known comment ids" });
      continue;
    }

    let target = byId.get(op.id) ?? byId.get(slugify(op.id));
    if (!target && op.title) {
      let best: { rule: Rule; score: number } | null = null;
      for (const r of rules) {
        const score = titleSimilarity(op.title, r.title);
        if (score >= DUPLICATE_TITLE_SIMILARITY && (!best || score > best.score)) best = { rule: r, score };
      }
      if (best) {
        target = best.rule;
        report.dedupedIntoExisting.push({ proposed: op.id, into: best.rule.id });
      }
    }

    if (target) {
      const have = new Set(target.evidence.map((e) => e.id));
      for (const e of evidence) if (!have.has(e.id)) target.evidence.push(e);
      target.globs = [...new Set([...target.globs, ...cleanGlobs(op.globs)])];
      if (op.description?.trim()) target.description = op.description.trim();
      const code = cleanCode(op.code);
      if (code && !target.code) target.code = code;
      if (!report.updated.includes(target.id)) report.updated.push(target.id);
      continue;
    }

    if (!op.title || !op.description) {
      report.skipped.push({ id: op.id, reason: `"update" for unknown rule and no title/description to create it` });
      continue;
    }
    const rule: Rule = {
      id: uniqueId(op.id, new Set(byId.keys())),
      title: op.title.trim(),
      description: op.description.trim(),
      globs: cleanGlobs(op.globs),
      weight: 0,
      occurrences: 0,
      reviewers: [],
      firstSeen: "",
      lastSeen: "",
      examples: [],
      evidence: dedupeEvidence(evidence),
      status: "candidate",
    };
    const code = cleanCode(op.code);
    if (code) rule.code = code;
    rules.push(rule);
    byId.set(rule.id, rule);
    report.created.push(rule.id);
  }

  const recomputed = rules.map((r) => recompute(r, ctx));
  return { file: { ...file, rules: sortRules(recomputed), generatedAt: ctx.now.toISOString() }, report };
}

function dedupeEvidence(evidence: readonly EvidenceRef[]): EvidenceRef[] {
  const seen = new Map<string, EvidenceRef>();
  for (const e of evidence) if (!seen.has(e.id)) seen.set(e.id, e);
  return [...seen.values()];
}

export function computeWeight(evidence: readonly EvidenceRef[], now: Date): number {
  const reviewers = new Set(evidence.map((e) => e.reviewer.toLowerCase())).size;
  let recency = 0;
  for (const e of evidence) {
    const ageDays = Math.max(0, (now.getTime() - Date.parse(e.date)) / 86_400_000);
    recency += Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
  }
  return Math.round(recency * (1 + 0.5 * Math.max(0, reviewers - 1)) * 100) / 100;
}

function quoteOf(body: string): string {
  const prose = cleanBody(body)
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (prose.length <= 200) return prose;
  const cut = prose.slice(0, 200);
  const sentenceEnd = cut.search(/[.!?](?=\s)[^.!?]*$/);
  return (sentenceEnd > 80 ? cut.slice(0, sentenceEnd + 1) : cut.replace(/\s+\S*$/, "")) + "…";
}

/** Picks up to 3 examples from different PRs, most recent first, preferring substantive comments. */
function pickExamples(evidence: readonly EvidenceRef[], comments: ReadonlyMap<string, ReviewComment>, fallback: RuleExample[]): RuleExample[] {
  const available = evidence.map((e) => comments.get(e.id)).filter((c): c is ReviewComment => Boolean(c));
  if (!available.length) return fallback;
  available.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || quoteOf(b.body).length - quoteOf(a.body).length);
  const out: RuleExample[] = [];
  const prs = new Set<number>();
  for (const c of available) {
    if (prs.has(c.pr)) continue;
    const quote = quoteOf(c.body);
    if (quote.length < 15) continue;
    prs.add(c.pr);
    out.push({ pr: c.pr, url: c.url, reviewer: c.author, quote });
    if (out.length === 3) break;
  }
  return out.length ? out : fallback;
}

export function recompute(rule: Rule, ctx: MergeContext): Rule {
  const evidence = dedupeEvidence(rule.evidence).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const counts = new Map<string, number>();
  for (const e of evidence) counts.set(e.reviewer, (counts.get(e.reviewer) ?? 0) + 1);
  const reviewers = [...counts.entries()].map(([login, count]) => ({ login, count })).sort((a, b) => b.count - a.count || a.login.localeCompare(b.login));
  const globs = rule.globs.length ? rule.globs : deriveGlobs(evidence.map((e) => e.path ?? "").filter(Boolean));
  // A convention is "recurring" only if it came up in several PRs, not several times in one.
  const distinctPrs = new Set(evidence.map((e) => e.pr)).size;
  const status = rule.status === "muted" ? "muted" : distinctPrs >= ctx.minOccurrences ? "active" : "candidate";
  const out: Rule = {
    ...rule,
    globs,
    evidence,
    occurrences: evidence.length,
    reviewers,
    firstSeen: evidence[0]?.date ?? "",
    lastSeen: evidence[evidence.length - 1]?.date ?? "",
    weight: computeWeight(evidence, ctx.now),
    examples: pickExamples(evidence, ctx.comments, rule.examples),
    status,
  };
  return out;
}

const STATUS_ORDER: Record<Rule["status"], number> = { active: 0, candidate: 1, muted: 2 };

export function sortRules(rules: readonly Rule[]): Rule[] {
  return [...rules].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.weight - a.weight || a.id.localeCompare(b.id));
}

/** Comment ids listed in a batch file (`[c_123] PR#...` lines). */
export function batchCommentIds(batchText: string): string[] {
  return [...batchText.matchAll(/^\[([cr]_\d+)\]/gm)].map((m) => m[1]!);
}

/** Compact index of existing rules so Claude can map new comments onto them. */
export function rulesIndex(file: RulesFile | null): string {
  const rules = (file?.rules ?? []).filter((r) => r.status !== "muted");
  if (!rules.length) return "(no rules yet: every theme will be a new rule)";
  return rules.map((r) => `- ${r.id} | ${r.title} | ${r.globs.join(", ")} | ${r.occurrences}x${r.status === "candidate" ? " (candidate)" : ""}`).join("\n");
}
