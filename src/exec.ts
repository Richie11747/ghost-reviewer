import { spawn } from "node:child_process";
import { GhostError } from "./errors.ts";

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs a binary without a shell. Throws GhostError if the binary is missing. */
export function run(
  cmd: string,
  args: string[],
  opts: { cwd?: string; input?: string } = {},
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, windowsHide: true });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => err.push(d));
    child.on("error", (e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") {
        reject(missingTool(cmd));
      } else {
        reject(e);
      }
    });
    child.on("close", (code) => {
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
    if (opts.input !== undefined) child.stdin.end(opts.input);
    else child.stdin.end();
  });
}

function missingTool(cmd: string): GhostError {
  if (cmd === "gh") {
    return new GhostError(
      "gh-missing",
      "GitHub CLI (gh) is not installed or not on PATH.",
      "Install it from https://cli.github.com and run `gh auth login`.",
    );
  }
  if (cmd === "git") {
    return new GhostError("git-missing", "git is not installed or not on PATH.", "Install git from https://git-scm.com.");
  }
  return new GhostError("tool-missing", `Required tool "${cmd}" was not found on PATH.`);
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
