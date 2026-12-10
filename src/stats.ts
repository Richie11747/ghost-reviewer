import { codeFileCount } from "./merge.ts";
import type { EvidenceRef, FetchState, ReviewComment, Rule, RulesFile } from "./types.ts";

/**
 * /ghost:stats: a shareable markdown overview of what the team's reviewers keep saying.
 * Pure and deterministic. Works from rules.json alone; richer with the local comment cache.
 */

export interface StatsInput {
  rules: RulesFile;
  comments: readonly ReviewComment[];
  state: FetchState | null;
  top?: number;
}

const BLOCKS = ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉"];

export function bar(value: number, max: number, width = 12): string {
  if (max <= 0 || value <= 0) return "";
  const eighths = Math.max(1, Math.round((value / max) * width * 8));
  return "█".repeat(Math.floor(eighths / 8)) + BLOCKS[eighths % 8];
}

const SPARKS = "▁▂▃▄▅▆▇█";
export function sparkline(values: readonly number[]): string {
  const max = Math.max(...values, 0);
  if (max === 0) return values.map(() => SPARKS[0]).join("");
  return values.map((v) => SPARKS[Math.min(7, Math.round((v / max) * 7))]).join("");
}

function pct(n: number, d: number): string {
  return d ? `${Math.round((n / d) * 100)}%` : "0%";
}

function month(date: string): string {
  return date.slice(0, 7);
}

function monthsBetween(first: string, last: string): string[] {
  const out: string[] = [];
  let [y, m] = first.split("-").map(Number) as [number, number];
  const [ly, lm] = last.split("-").map(Number) as [number, number];
  while (y < ly || (y === ly && m <= lm)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m++;
    if (m === 13) {
      m = 1;
      y++;
    }
  }
  return out;
}

/** Months for spans up to 18 months, quarters up to 4 years, otherwise years: always a readable chart. */
export function activityBuckets(sortedDates: readonly string[]): { unit: string; buckets: string[]; counts: number[] } {
  const months = monthsBetween(month(sortedDates[0]!), month(sortedDates[sortedDates.length - 1]!));
  let unit = "month";
  let keyOf = (m: string) => m;
  if (months.length > 48) {
    unit = "year";
    keyOf = (m) => m.slice(0, 4);
  } else if (months.length > 18) {
    unit = "quarter";
    keyOf = (m) => `${m.slice(0, 4)}-Q${Math.ceil(Number(m.slice(5, 7)) / 3)}`;
  }
  const buckets = [...new Set(months.map(keyOf))];
  const tally = new Map<string, number>(buckets.map((b) => [b, 0]));
  for (const d of sortedDates) {
    const k = keyOf(month(d));
    tally.set(k, (tally.get(k) ?? 0) + 1);
  }
  return { unit, buckets, counts: buckets.map((b) => tally.get(b)!) };
}

export type Trend ="new" | "rising" | "steady" | "fading";

/** Compares a rule's share of review attention in the second half of the time span vs the first. */
export function trendOf(rule: Rule, allDates: readonly string[]): Trend {
  if (allDates.length < 4 || rule.evidence.length < 2) return "steady";
  const sorted = [...allDates].sort();
  const mid = sorted[Math.floor(sorted.length / 2)]!;
  const firstTotal = sorted.filter((d) => d < mid).length || 1;
  const secondTotal = sorted.length - firstTotal || 1;
  const first = rule.evidence.filter((e) => e.date < mid).length;
  const second = rule.evidence.length - first;
  if (first === 0) return second >= 2 ? "new" : "steady";
  const ratio = second / secondTotal / (first / firstTotal);
  if (ratio >= 1.5) return "rising";
  if (ratio <= 0.6) return "fading";
  return "steady";
}

const TREND_ICON: Record<Trend, string> = { new: "🆕 new", rising: "↗ rising", steady: "→ steady", fading: "↘ fading" };

function prCount(rule: Rule): number {
  return new Set(rule.evidence.map((e) => e.pr)).size;
}

function dirOf(path: string): string {
  const segs = path.split("/");
  return segs.length <= 1 ? "(repo root)" : segs.slice(0, Math.min(2, segs.length - 1)).join("/") + "/";
}

/** Conventions the code itself follows (learned by `ghost scan`), most widespread first. */
function codeSection(rules: readonly Rule[], filesScanned: number | undefined, top: number): string[] {
  const conventions = rules
    .filter((r) => r.status === "active" && codeFileCount(r) > 0)
    .sort((a, b) => codeFileCount(b) - codeFileCount(a) || b.weight - a.weight)
    .slice(0, top);
  if (!conventions.length) return [];
  const max = codeFileCount(conventions[0]!);
  const out = [
    "## 🧬 How the code is written",
    "",
    `Conventions the codebase already follows${filesScanned ? ` (from ${filesScanned} source files read by \`ghost scan\`)` : ""}. Claude follows them in every edit.`,
    "",
    "| # | Convention | Files | Example |",
    "|--:|---|---|---|",
  ];
  conventions.forEach((r, i) => {
    const n = codeFileCount(r);
    const ex = r.codeEvidence?.find((c) => c.snippet) ?? r.codeEvidence?.[0];
    const where = ex ? `\`${ex.path}:${ex.line}\`` : "–";
    out.push(`| ${i + 1} | **${r.title}**<br><sub>\`${r.globs.join("`, `")}\`</sub> | \`${bar(n, max)}\` ${n} | ${where} |`);
  });
  out.push("");
  return out;
}

export function renderStats(input: StatsInput): string {
  const top = input.top ?? 10;
  // Review-backed rules drive the reviewer sections; code-only conventions get their own section.
  const active = input.rules.rules.filter((r) => r.status === "active" && r.evidence.length > 0);
  const footer = `<sub>Generated by [ghost-reviewer](https://github.com/Richie11747/ghost-reviewer) on ${input.rules.generatedAt.slice(0, 10)}. Rules: \`.claude/ghost/rules.md\`.</sub>`;
  const code = codeSection(input.rules.rules, input.rules.source.filesScanned, top);
  const evidence: Array<EvidenceRef & { rule: Rule }> = active.flatMap((r) => r.evidence.map((e) => ({ ...e, rule: r })));
  // Prefer the full comment cache for volume numbers; fall back to rule evidence.
  const comments = input.comments.length ? input.comments : null;
  const datedItems = comments ? comments.map((c) => ({ date: c.createdAt.slice(0, 10), author: c.author, path: c.path })) : evidence.map((e) => ({ date: e.date, author: e.reviewer, path: e.path }));
  const allDates = datedItems.map((d) => d.date).filter(Boolean).sort();
  const dropped = Object.values(input.state?.dropped ?? {}).reduce((a, b) => a + b, 0);
  const kept = comments?.length ?? input.rules.source.commentsKept;
  const prs = input.state?.processedPrs.length ?? input.rules.source.prsScanned;
  const reviewers = new Set(datedItems.map((d) => d.author));

  const out: string[] = [
    `# 👻 What ${input.rules.repo} reviewers keep saying`,
    "",
    `> **${prs}** merged PRs · **${kept}** human review comments from **${reviewers.size}** reviewers` +
      (dropped ? ` (${dropped} more filtered as noise: LGTMs, bots, author replies)` : "") +
      ` · **${active.length}** recurring team rule${active.length === 1 ? "" : "s"}` +
      (allDates.length ? ` · ${allDates[0]} → ${allDates[allDates.length - 1]}` : ""),
    "",
  ];

  if (!active.length) {
    if (code.length && !prs && !kept) {
      // Learned from the code only: no reviewer numbers to show.
      return [`# 👻 How ${input.rules.repo} writes code`, "", "> No PR review history learned yet: these rules come from the code itself.", "", ...code, "---", "", footer].join("\n") + "\n";
    }
    if (code.length) {
      out.push("No recurring review themes yet (scan more PRs with `/ghost:learn --prs 500`).", "", ...code, "---", "", footer);
    } else {
      out.push("No recurring rules yet. Run `/ghost:learn` (or scan more PRs with `--prs 500`), or `/ghost:learn --from-code` to learn from the code itself.");
    }
    return out.join("\n") + "\n";
  }

  // Top themes
  const themes = active.slice().sort((a, b) => b.occurrences - a.occurrences || b.weight - a.weight).slice(0, top);
  const maxOcc = themes[0]!.occurrences;
  const covered = new Set(evidence.map((e) => e.id)).size;
  out.push(
    themes.length === 1 ? "## 🔝 What reviewers ask for most" : `## 🔝 Top ${themes.length} things reviewers ask for`,
    "",
    `${themes.length === 1 ? "This theme accounts" : `These ${themes.length} themes account`} for ${pct(themes.reduce((a, r) => a + r.occurrences, 0), kept)} of all review comments` +
      (covered ? ` (all ${active.length} rules: ${pct(covered, kept)}).` : "."),
    "",
    "| # | Theme | Mentions | PRs | Raised by | Trend |",
    "|--:|---|---|--:|---|---|",
  );
  themes.forEach((r, i) => {
    const by = r.reviewers.slice(0, 2).map((rv) => `@${rv.login} ${rv.count}`).join(", ") + (r.reviewers.length > 2 ? ` +${r.reviewers.length - 2}` : "");
    out.push(`| ${i + 1} | **${r.title}**<br><sub>\`${r.globs.join("`, `")}\`</sub> | \`${bar(r.occurrences, maxOcc)}\` ${r.occurrences} | ${prCount(r)} | ${by} | ${TREND_ICON[trendOf(r, allDates)]} |`);
  });
  out.push("");

  // Who cares about what
  const totalsByReviewer = new Map<string, number>();
  for (const d of datedItems) totalsByReviewer.set(d.author, (totalsByReviewer.get(d.author) ?? 0) + 1);
  const ruleTotals = new Map(active.map((r) => [r.id, r.occurrences]));
  const evidenceTotal = evidence.length || 1;
  const topReviewers = [...totalsByReviewer.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8);
  out.push("## 🧑‍⚖️ Who cares about what", "", "| Reviewer | Comments | Most often asks for | Signature theme |", "|---|--:|---|---|");
  for (const [login, total] of topReviewers) {
    const mine = evidence.filter((e) => e.reviewer === login);
    const perRule = new Map<string, number>();
    for (const e of mine) perRule.set(e.rule.id, (perRule.get(e.rule.id) ?? 0) + 1);
    const ranked = [...perRule.entries()].sort((a, b) => b[1] - a[1]);
    const titleOf = (id: string) => active.find((r) => r.id === id)!.title;
    const focus = ranked.slice(0, 2).map(([id, n]) => `${titleOf(id)} (${n})`).join("; ") || "–";
    let signature = "–";
    if (mine.length >= 3) {
      let best: { id: string; lift: number } | null = null;
      for (const [id, n] of perRule) {
        if (n < 2) continue;
        const lift = n / mine.length / (ruleTotals.get(id)! / evidenceTotal);
        if (!best || lift > best.lift) best = { id, lift };
      }
      if (best && best.lift >= 1.5) signature = `${titleOf(best.id)} (${best.lift.toFixed(1)}× team avg)`;
    }
    out.push(`| @${login} | ${total} | ${focus} | ${signature} |`);
  }
  out.push("");

  // Activity over time
  if (allDates.length) {
    const { unit, buckets, counts } = activityBuckets(allDates);
    const maxCount = Math.max(...counts);
    const width = Math.max(...buckets.map((b) => b.length));
    out.push(
      `## 📈 Review comments per ${unit}`,
      "",
      "```",
      ...buckets.map((b, i) => `${b.padEnd(width)}  ${bar(counts[i]!, maxCount, 30).padEnd(31)} ${counts[i]}`),
      "```",
      "",
      `Trend: \`${sparkline(counts)}\``,
      "",
    );
    const trends = active.map((r) => ({ r, t: trendOf(r, allDates) }));
    const rising = trends.filter((x) => x.t === "rising" || x.t === "new").slice(0, 3);
    const fading = trends.filter((x) => x.t === "fading").slice(0, 3);
    if (rising.length) out.push(`**Heating up:** ${rising.map((x) => x.r.title).join(" · ")}`, "");
    if (fading.length) out.push(`**Cooling down** (fewer reminders needed lately): ${fading.map((x) => x.r.title).join(" · ")}`, "");
  }

  // Hotspots
  const withPath = datedItems.filter((d) => d.path);
  if (withPath.length) {
    const byDir = new Map<string, number>();
    for (const d of withPath) byDir.set(dirOf(d.path!), (byDir.get(dirOf(d.path!)) ?? 0) + 1);
    const dirs = [...byDir.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
    out.push("## 🔥 Hotspots", "", "| Where | Review comments | Most common theme |", "|---|--:|---|");
    for (const [dir, n] of dirs) {
      const themeCounts = new Map<string, number>();
      for (const e of evidence) if (e.path && dirOf(e.path) === dir) themeCounts.set(e.rule.title, (themeCounts.get(e.rule.title) ?? 0) + 1);
      const theme = [...themeCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "–";
      out.push(`| \`${dir}\` | ${n} | ${theme} |`);
    }
    out.push("");
  }

  // Quote wall
  const quotes = themes.slice(0, 3).flatMap((r) => r.examples.slice(0, 1).map((ex) => ({ r, ex })));
  if (quotes.length) {
    out.push("## 💬 Straight from the reviews", "");
    for (const { r, ex } of quotes) out.push(`> "${ex.quote}"<br>— @${ex.reviewer} in [#${ex.pr}](${ex.url}) · _${r.title}_`, "");
  }

  out.push(...code, "---", "", footer);
  return out.join("\n") + "\n";
}
