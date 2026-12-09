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

export function renderRule(rule: Rule, index: number): string {
  const lines = [
    `### ${index}. ${rule.title}`,
    "",
    `\`${rule.id}\` · weight **${rule.weight}** · ${rule.occurrences} comments · ${reviewerList(rule)} · ${rule.firstSeen} → ${rule.lastSeen}`,
    "",
    `**Applies to:** ${rule.globs.map((g) => `\`${g}\``).join(", ")}`,
    "",
    rule.description,
  ];
  if (rule.code?.bad || rule.code?.good) {
    const lang = langOf(rule.globs);
    if (rule.code.bad) lines.push("", "Avoid:", "", fence(rule.code.bad, lang));
    if (rule.code.good) lines.push("", "Prefer:", "", fence(rule.code.good, lang));
  }
  if (rule.examples.length) {
    lines.push("", "Evidence:");
    for (const ex of rule.examples) lines.push(`- [PR #${ex.pr}](${ex.url}) @${ex.reviewer}: "${ex.quote.replace(/\n/g, " ")}"`);
  }
  return lines.join("\n");
}

export function renderRulesMd(file: RulesFile): string {
  const active = file.rules.filter((r) => r.status === "active");
  const candidates = file.rules.filter((r) => r.status === "candidate");
  const muted = file.rules.filter((r) => r.status === "muted");
  const out = [
    `# Team review rules: ${file.repo}`,
    "",
    `> Learned by [ghost-reviewer](https://github.com/Richie11747/ghost-reviewer) from ${file.source.prsScanned} merged PRs and ${file.source.commentsKept} human review comments. ` +
      `Generated ${file.generatedAt.slice(0, 10)}. Edit \`rules.json\` (or set \`"status": "muted"\`) to adjust; re-run \`/ghost:learn\` to update.`,
    "",
    `**${active.length} active rule${active.length === 1 ? "" : "s"}**, ranked by weight (recent comments from more reviewers count more).`,
    "",
  ];
  active.forEach((r, i) => out.push(renderRule(r, i + 1), ""));
  if (candidates.length) {
    out.push(`## Candidates (${candidates.length})`, "", "Themes seen in a single PR so far. They become active when reviewers raise them in another PR.", "");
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
