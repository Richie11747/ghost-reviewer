/**
 * Tiny, dependency-free glob matcher (gitignore-flavoured).
 *
 * Supported: `*`, `**`, `?`, `{a,b}` (nestable), `[abc]`, `[!abc]`.
 * A pattern without a `/` matches the basename at any depth (`*.ts` == `**\/*.ts`).
 * Paths are compared repo-relative with forward slashes.
 */

const cache = new Map<string, RegExp>();

export function normalizePath(p: string): string {
  let out = p.replace(/\\/g, "/");
  while (out.startsWith("./")) out = out.slice(2);
  return out.replace(/^\/+/, "");
}

export function globToRegExp(glob: string): RegExp {
  const cached = cache.get(glob);
  if (cached) return cached;
  let g = normalizePath(glob.trim());
  if (g === "" || g === "**") g = "**";
  else if (!g.includes("/")) g = `**/${g}`;
  else if (g.endsWith("/")) g = `${g}**`;
  const re = new RegExp(`^${translate(g)}$`);
  cache.set(glob, re);
  return re;
}

function translate(g: string): string {
  let out = "";
  let i = 0;
  while (i < g.length) {
    const c = g[i]!;
    if (c === "*") {
      if (g[i + 1] === "*") {
        const prevSlash = i === 0 || g[i - 1] === "/";
        const nextSlash = g[i + 2] === "/";
        if (prevSlash && nextSlash) {
          // `**/` — zero or more directories.
          out += "(?:.*/)?";
          i += 3;
          continue;
        }
        // `**` anywhere else — anything, across directories.
        out += ".*";
        i += 2;
        continue;
      }
      out += "[^/]*";
      i++;
      continue;
    }
    if (c === "?") {
      out += "[^/]";
      i++;
      continue;
    }
    if (c === "[") {
      const close = g.indexOf("]", i + 1);
      if (close > i + 1) {
        let body = g.slice(i + 1, close);
        if (body.startsWith("!")) body = "^" + body.slice(1);
        out += `[${body.replace(/\\/g, "\\\\")}]`;
        i = close + 1;
        continue;
      }
    }
    if (c === "{") {
      const close = matchingBrace(g, i);
      if (close > 0) {
        const parts = splitTopLevel(g.slice(i + 1, close));
        out += `(?:${parts.map(translate).join("|")})`;
        i = close + 1;
        continue;
      }
    }
    out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    i++;
  }
  return out;
}

function matchingBrace(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === "{") depth++;
    else if (s[i] === "}" && --depth === 0) return i;
  }
  return -1;
}

function splitTopLevel(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "{") depth++;
    else if (s[i] === "}") depth--;
    else if (s[i] === "," && depth === 0) {
      parts.push(s.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(s.slice(start));
  return parts;
}

export function matchGlob(path: string, glob: string): boolean {
  return globToRegExp(glob).test(normalizePath(path));
}

export function matchAny(path: string, globs: readonly string[]): boolean {
  const p = normalizePath(path);
  return globs.some((g) => globToRegExp(g).test(p));
}

function extOf(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1) : "";
}

/**
 * Derives reasonable globs from the file paths a rule's evidence touched.
 * Groups by the first two directory levels and narrows to an extension when uniform.
 */
export function deriveGlobs(paths: readonly string[]): string[] {
  const clean = paths.map(normalizePath).filter(Boolean);
  if (clean.length === 0) return ["**"];
  const groups = new Map<string, Set<string>>();
  for (const p of clean) {
    const key = p.split("/").slice(0, -1).slice(0, 2).join("/");
    if (!groups.has(key)) groups.set(key, new Set());
    groups.get(key)!.add(extOf(p));
  }
  // Too scattered to be a directory rule: fall back to extension-only globs.
  if (groups.size > 4) {
    const exts = new Set(clean.map(extOf));
    if (exts.has("") || exts.size > 3) return ["**"];
    return [...exts].sort().map((e) => `**/*.${e}`);
  }
  const out: string[] = [];
  for (const [dir, exts] of [...groups.entries()].sort()) {
    const only = exts.size === 1 ? [...exts][0] : "";
    const tail = only ? `**/*.${only}` : "**";
    out.push(dir ? `${dir}/${tail}` : tail);
  }
  return out;
}
