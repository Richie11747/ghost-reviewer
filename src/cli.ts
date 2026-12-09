#!/usr/bin/env node
import { formatError, GhostError } from "./errors.ts";
import { runFetch } from "./learn.ts";

/**
 * ghost CLI — the deterministic half of ghost-reviewer.
 * Skills (/ghost:learn, /ghost:review, /ghost:stats) call it; Claude does the judgement.
 */

export interface ParsedArgs {
  _: string[];
  flags: Record<string, string | boolean>;
}

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const out: ParsedArgs = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) {
        out.flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          out.flags[a.slice(2)] = next;
          i++;
        } else {
          out.flags[a.slice(2)] = true;
        }
      }
    } else {
      out._.push(a);
    }
  }
  return out;
}

export function intFlag(flags: ParsedArgs["flags"], name: string): number | undefined {
  const v = flags[name];
  if (v === undefined || v === true) return undefined;
  const n = Number.parseInt(String(v), 10);
  if (!Number.isFinite(n) || n <= 0) throw new GhostError("bad-flag", `--${name} must be a positive integer, got "${String(v)}".`);
  return n;
}

export function strFlag(flags: ParsedArgs["flags"], name: string): string | undefined {
  const v = flags[name];
  return typeof v === "string" ? v : undefined;
}

const HELP = `ghost — learn your team's review rules from GitHub PR history

Usage: ghost <command> [options]

Commands:
  fetch [--prs N] [--full] [--repo owner/name]
        Download review comments of merged PRs, filter noise, write batches for clustering.
`;

type Handler = (args: ParsedArgs) => Promise<void>;

const commands: Record<string, Handler> = {
  async fetch(args) {
    const summary = await runFetch({
      cwd: process.cwd(),
      prs: intFlag(args.flags, "prs"),
      full: args.flags.full === true,
      repo: strFlag(args.flags, "repo"),
    });
    process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
  },
};

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._.shift();
  if (!cmd || cmd === "help" || args.flags.help) {
    process.stdout.write(HELP);
    return;
  }
  const handler = commands[cmd];
  if (!handler) throw new GhostError("unknown-command", `Unknown command "${cmd}".`, "Run `ghost help`.");
  await handler(args);
}

main().catch((err: unknown) => {
  process.stderr.write(formatError(err) + "\n");
  process.exit(1);
});
