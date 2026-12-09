/** An expected failure with a message and an actionable hint for the user. */
export class GhostError extends Error {
  readonly hint: string | undefined;
  readonly code: string;

  constructor(code: string, message: string, hint?: string) {
    super(message);
    this.name = "GhostError";
    this.code = code;
    this.hint = hint;
  }
}

export function formatError(err: unknown): string {
  if (err instanceof GhostError) {
    return `ghost: ${err.message}${err.hint ? `\n  hint: ${err.hint}` : ""}`;
  }
  const msg = err instanceof Error ? (err.stack ?? err.message) : String(err);
  return `ghost: unexpected error: ${msg}\n  Please report this at https://github.com/Richie11747/ghost-reviewer/issues`;
}
