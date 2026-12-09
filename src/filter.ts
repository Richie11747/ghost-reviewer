import { matchAny } from "./glob.ts";
import type { ReviewComment } from "./types.ts";

/**
 * Noise filtering: keeps only comments that could teach us a team convention.
 * Everything here is deterministic and covered by tests.
 */

export type NoiseReason =
  | "bot"
  | "deleted-user"
  | "pr-author"
  | "ignored-author"
  | "empty"
  | "chit-chat"
  | "too-short"
  | "command"
  | "excluded-path";

const KNOWN_BOTS = new Set([
  "dependabot",
  "renovate",
  "github-actions",
  "codecov",
  "codecov-commenter",
  "coveralls",
  "sonarcloud",
  "sonarqubecloud",
  "netlify",
  "vercel",
  "copilot",
  "copilot-pull-request-reviewer",
  "coderabbitai",
  "sourcery-ai",
  "deepsource-autofix",
  "gemini-code-assist",
  "pre-commit-ci",
  "allcontributors",
  "changeset-bot",
  "linear",
  "mergify",
  "kodiakhq",
  "stale",
  "welcome",
  "claude",
]);

/** Words that, alone, never carry a review rule ("LGTM, thanks!", "Nice catch 👍"). */
const CHIT_CHAT_WORDS = new Set(
  (
    "lgtm sgtm lg looks look good great nice cool neat awesome perfect excellent amazing lovely " +
    "thanks thank thx ty tyvm cheers kudos you very much so a lot all for this that it to me i " +
    "ok okay k kk done fixed addressed updated resolved ship merge merging merged approve approved " +
    "catch agreed agree yes yep yeah sure np no problem will do now again +1 thumbsup tada " +
    "work job well really just the and as is looking"
  ).split(/\s+/),
);

export interface FilterOptions {
  ignoreAuthors?: readonly string[];
  include?: readonly string[];
  exclude?: readonly string[];
}

export function isBot(login: string, authorType: string): boolean {
  if (authorType === "Bot") return true;
  const l = login.toLowerCase();
  if (l.endsWith("[bot]")) return true;
  if (KNOWN_BOTS.has(l)) return true;
  return /(^bot[-_])|([-_]bot$)/.test(l);
}

/** Strips quotes, HTML comments and images; collapses whitespace. */
export function cleanBody(body: string): string {
  return body
    .replace(/<!--[\s\S]*?-->/g, " ")
    .split(/\r?\n/)
    .filter((line) => !/^\s*>/.test(line))
    .join("\n")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/<img[^>]*>/gi, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Prose only: drops code fences (including ```suggestion blocks) and markdown punctuation. */
function proseOf(body: string): string {
  return cleanBody(body)
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/`[^`]*`/g, " code ")
    .replace(/:[a-z0-9_+-]+:/g, " ")
    .replace(/https?:\/\/\S+/g, " link ")
    .replace(/[\p{Extended_Pictographic}\u{FE0F}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function hasSuggestion(body: string): boolean {
  return /```suggestion/.test(body);
}

/** Returns why a comment is noise, or null if it should be kept. */
export function classifyNoise(c: ReviewComment, opts: FilterOptions = {}): NoiseReason | null {
  const login = (c.author || "").trim();
  if (!login || login.toLowerCase() === "ghost") return "deleted-user";
  if (isBot(login, c.authorType)) return "bot";
  if (login.toLowerCase() === (c.prAuthor || "").toLowerCase()) return "pr-author";
  if (opts.ignoreAuthors?.some((a) => a.toLowerCase() === login.toLowerCase())) return "ignored-author";

  if (c.path) {
    if (opts.exclude?.length && matchAny(c.path, opts.exclude)) return "excluded-path";
    if (opts.include?.length && !matchAny(c.path, opts.include)) return "excluded-path";
  }

  const cleaned = cleanBody(c.body);
  if (!cleaned) return "empty";
  if (/^\s*[/@]\S+/.test(cleaned) && cleaned.split(/\s+/).length <= 4) return "command";

  const suggestion = hasSuggestion(c.body);
  const prose = proseOf(c.body);
  const words = prose
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+\s'-]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);

  if (!suggestion) {
    if (words.length === 0) return "empty";
    if (words.length <= 10 && words.every((w) => CHIT_CHAT_WORDS.has(w.replace(/'/g, "")))) return "chit-chat";
    if (prose.replace(/\s/g, "").length < 12) return "too-short";
  }
  return null;
}

export interface FilterResult {
  kept: ReviewComment[];
  dropped: Record<string, number>;
}

export function filterComments(comments: readonly ReviewComment[], opts: FilterOptions = {}): FilterResult {
  const kept: ReviewComment[] = [];
  const dropped: Record<string, number> = {};
  for (const c of comments) {
    const reason = classifyNoise(c, opts);
    if (reason) dropped[reason] = (dropped[reason] ?? 0) + 1;
    else kept.push(c);
  }
  return { kept, dropped };
}
