import { codeFileCount } from "./merge.ts";
import type { Rule, RulesFile } from "./types.ts";

/** Renders rules.md: the human-readable, reviewable twin of rules.json. */

function fence(code: string, lang = ""): string {
  const ticks = code.includes("```") ? "````" : "```";
  return `${ticks}${lang}\n${code}\n${ticks}`;
}

function langOf(globs: readonly string[]): string {
  const m = globs.join(" ").match(/\*\.(\w+)/);
  const ext = m?.[1] ?? "";
  const map: Record<string, string> = { ts: "ts", tsx: "tsx", js: "js", jsx: "jsx", py: "python", go: "go", rs: "rust", rb: "ruby", java: "java", kt: "kotlin", cs: "csharp", php: "php", swift: "swift", md: "markdown" };
  return map[ext] ?? "";
}

export function reviewerList(rule: Rule, max = 3): string {
  const shown = rule.reviewers.slice(0, max).map((r) => `@${r.login} (${r.count})`);
  const rest = rule.reviewers.length - shown.length;
  return shown.join(", ") + (rest > 0 ? ` +${rest} more` : "");
}

/** "12 comments · @martin (8) · 2025-01-02 → 2026-11-20 · followed in 9 files" */
export function provenance(rule: Rule): string {
  const parts: string[] = [];
  if (rule.occurrences) parts.push(`${rule.occurrences} comments`, reviewerList(rule), `${rule.firstSeen} → ${rule.lastSeen}`);
  const files = codeFileCount(rule);
  if (files) parts.push(`followed in ${files} file${files === 1 ? "" : "s"} of the code`);
  return parts.join(" · ");
}

/** "forbids `print\(` in added lines · enforced · 98% of 120 files conform" */
export function describeCheck(rule: Rule): string | null {
  const c = rule.check;
  if (!c) return null;
  const pat = (c.forbid ?? c.require ?? "").replace(/`/g, "'");
  const what = c.forbid !== undefined ? `forbids \`${pat}\` in added lines` : `${c.allFiles ? "changed" : "new"} files must match \`${pat}\``;
  const level = c.severity === "error" ? "**enforced** (blocks edits, pushes and CI)" : "advisory (reported, never blocks)";
  const m = c.measured;
  const measured = m ? ` · ${m.files ? Math.round((m.conforming / m.files) * 100) : 0}% of ${m.files} existing files conform (${m.at})` : "";
  return `${what} · ${level}${c.pinned ? ", pinned" : ""}${measured}`;
}

export function renderRule(rule: Rule, index: number): string {
  const lines = [
    `### ${index}. ${rule.title}`,
    "",
    `\`${rule.id}\` · weight **${rule.weight}** · ${provenance(rule)}`,
    "",
    `**Applies to:** ${rule.globs.map((g) => `\`${g}\``).join(", ")}`,
    "",
    rule.description,
  ];
  const check = describeCheck(rule);
  if (check) lines.push("", `**Automatic check:** ${check}`);
  if (rule.code?.bad || rule.code?.good) {
    const lang = langOf(rule.globs);
    if (rule.code.bad) lines.push("", "Avoid:", "", fence(rule.code.bad, lang));
    if (rule.code.good) lines.push("", "Prefer:", "", fence(rule.code.good, lang));
  }
  if (rule.examples.length) {
    lines.push("", "Evidence:");
    for (const ex of rule.examples) lines.push(`- [PR #${ex.pr}](${ex.url}) @${ex.reviewer}: "${ex.quote.replace(/\n/g, " ")}"`);
  }
  const refs = (rule.codeEvidence ?? []).filter((c, i, all) => all.findIndex((o) => o.path === c.path) === i).slice(0, 3);
  if (refs.length) {
    lines.push("", "In the code:");
    for (const c of refs) lines.push(`- \`${c.path}:${c.line}\`${c.snippet ? `: \`${c.snippet.replace(/`/g, "'")}\`` : ""}`);
  }
  return lines.join("\n");
}

function learnedFrom(file: RulesFile): string {
  const parts: string[] = [];
  if (file.source.prsScanned) parts.push(`${file.source.prsScanned} merged PRs and ${file.source.commentsKept} human review comments`);
  if (file.source.filesScanned) parts.push(`${file.source.filesScanned} source files`);
  return parts.join(" and ") || "this repository";
}

export function renderRulesMd(file: RulesFile): string {
  const active = file.rules.filter((r) => r.status === "active");
  const candidates = file.rules.filter((r) => r.status === "candidate");
  const muted = file.rules.filter((r) => r.status === "muted");
  const out = [
    `# Team review rules: ${file.repo}`,
    "",
    `> Learned by [ghost-reviewer](https://github.com/Richie11747/ghost-reviewer) from ${learnedFrom(file)}. ` +
      `Generated ${file.generatedAt.slice(0, 10)}. Edit \`rules.json\` (or set \`"status": "muted"\`) to adjust; re-run \`/ghost:learn\` to update.`,
    "",
    `**${active.length} active rule${active.length === 1 ? "" : "s"}**, ranked by weight (recent comments from more reviewers, and conventions followed across more files, count more).`,
    "",
  ];
  active.forEach((r, i) => out.push(renderRule(r, i + 1), ""));
  if (candidates.length) {
    out.push(`## Candidates (${candidates.length})`, "", "Themes seen in a single PR or in only a few files so far. They become active when reviewers raise them in another PR or more of the code follows them.", "");
    for (const r of candidates) out.push(`- \`${r.id}\`: ${r.title} (${r.globs.join(", ")})`);
    out.push("");
  }
  if (muted.length) {
    out.push(`## Muted (${muted.length})`, "");
    for (const r of muted) out.push(`- \`${r.id}\`: ${r.title}`);
    out.push("");
  }
  return out.join("\n");
}
