import { test } from "node:test";
import assert from "node:assert/strict";
import { addedLines, checkChange, checkProblem, formatGithub, formatText, measureCheck, severityFor, shouldFail, summarize } from "../src/check.ts";
import { parseUnifiedDiff } from "../src/diff.ts";
import { fromDiff } from "../src/check.ts";
import { applyOps } from "../src/merge.ts";
import { emptyRules } from "../src/store.ts";
import type { Rule, RuleCheck } from "../src/types.ts";

function rule(id: string, check: RuleCheck, globs = ["src/**"], status: Rule["status"] = "active"): Rule {
  return {
    id,
    title: `Title ${id}`,
    description: "d",
    globs,
    weight: 1,
    occurrences: 0,
    reviewers: [],
    firstSeen: "",
    lastSeen: "",
    examples: [],
    evidence: [],
    check,
    status,
  };
}

const noPrint = rule("no-print", { forbid: "^\\s*print\\(", message: "Use the logger, not print().", severity: "error" });
const future = rule("future-annotations", { require: "^from __future__ import annotations$", severity: "warning" }, ["src/**/*.py"]);

test("proposed checks are validated", () => {
  assert.equal(checkProblem({ forbid: "\\bprint\\(" }), null);
  assert.match(checkProblem({})!, /exactly one/);
  assert.match(checkProblem({ forbid: "a", require: "b" })!, /exactly one/);
  assert.match(checkProblem({ forbid: "(" })!, /invalid regex/);
  assert.match(checkProblem({ forbid: ".*" })!, /empty string/);
  assert.match(checkProblem({ forbid: "(a+)+b" })!, /nested quantifiers/);
  assert.match(checkProblem({ forbid: "x".repeat(301) })!, /longer than/);
});

test("forbid flags only added lines, with line numbers", () => {
  const diff = parseUnifiedDiff(
    [
      "diff --git a/src/app.py b/src/app.py",
      "--- a/src/app.py",
      "+++ b/src/app.py",
      "@@ -1,3 +1,4 @@",
      " print('legacy, unchanged')",
      "-x = 1",
      "+x = 2",
      "+print(x)",
      " pprint(x)",
      "",
    ].join("\n"),
  );
  const v = checkChange(fromDiff(diff[0]!), [noPrint]);
  assert.equal(v.length, 1);
  assert.deepEqual([v[0]!.line, v[0]!.text, v[0]!.severity, v[0]!.message], [3, "print(x)", "error", "Use the logger, not print()."]);
});

test("require applies to new files only (unless allFiles), and globs/status are honoured", () => {
  const good = { path: "src/a.py", added: addedLines("from __future__ import annotations\nx = 1"), isNew: true };
  const bad = { path: "src/b.py", added: addedLines("x = 1"), isNew: true };
  assert.deepEqual(checkChange(good, [future]), []);
  assert.equal(checkChange(bad, [future])[0]!.line, 1);
  assert.deepEqual(checkChange({ ...bad, isNew: false }, [future]), []);
  const all = rule("future-all", { ...future.check!, allFiles: true }, ["src/**/*.py"]);
  assert.equal(checkChange({ ...bad, isNew: false, content: "x = 1\n" }, [all]).length, 1);
  assert.deepEqual(checkChange({ ...bad, path: "scripts/b.py" }, [future]), []);
  assert.deepEqual(checkChange(bad, [{ ...future, status: "candidate" }]), []);
});

test("ghost-ignore comments: on the line, the line above, per rule, and per file", () => {
  const added = addedLines(["print(1)  # ghost-ignore: no-print (CLI output)", "# ghost-ignore: no-print", "print(2)", "print(3)  # ghost-ignore: other-rule", "print(4)  # ghost-ignore"].join("\n"));
  const v = checkChange({ path: "src/x.py", added, isNew: false }, [noPrint]);
  assert.deepEqual(v.map((x) => x.line), [4]);
  const fileWide = addedLines("# ghost-ignore-file: no-print\nprint(1)");
  assert.deepEqual(checkChange({ path: "src/x.py", added: fileWide, isNew: false }, [noPrint]), []);
});

test("measuring decides what may block", () => {
  const files = [{ content: "log.info(1)" }, { content: "x = 1\n  print(2)" }, { content: "y" }, { content: "print(1)  # ghost-ignore" }];
  assert.deepEqual(measureCheck({ forbid: "^\\s*print\\(" }, files), { files: 4, conforming: 3 });
  assert.deepEqual(measureCheck({ require: "^from __future__" }, [{ content: "from __future__ import x" }, { content: "y" }]), { files: 2, conforming: 1 });
  assert.equal(severityFor({ files: 40, conforming: 39 }, 0.95), "error");
  assert.equal(severityFor({ files: 40, conforming: 30 }, 0.95), "warning");
  assert.equal(severityFor({ files: 2, conforming: 2 }, 0.95), "warning");
  assert.equal(severityFor(undefined, 0.95), "warning");
});

test("merge validates proposed checks and measures them against the code", () => {
  const measured: string[] = [];
  const ctx = {
    comments: new Map(),
    now: new Date("2026-12-01T00:00:00Z"),
    minOccurrences: 2,
    codeFiles: new Map([["src/a.py", 10], ["src/b.py", 10], ["src/c.py", 10]]),
    measure: (globs: readonly string[]) => (measured.push(globs.join()), { files: 50, conforming: 50 }),
  };
  const { file, report } = applyOps(
    emptyRules("o/r"),
    [
      { op: "create", id: "no-print", title: "Log, don't print", description: "d", globs: ["src/**/*.py"], codeRefs: ["src/a.py:1", "src/b.py:1", "src/c.py:1"], check: { forbid: "^\\s*print\\(" } },
      { op: "create", id: "bad", title: "Something else entirely", description: "d", codeRefs: ["src/a.py:2"], check: { forbid: ".*" } },
    ],
    ctx,
  );
  const r = file.rules.find((x) => x.id === "no-print")!;
  assert.deepEqual(r.check, { forbid: "^\\s*print\\(", severity: "error", measured: { files: 50, conforming: 50, at: "2026-12-01" } });
  assert.deepEqual(measured, ["src/**/*.py"]);
  assert.deepEqual(report.checks, [{ id: "no-print", severity: "error", files: 50, conforming: 50 }]);
  assert.equal(report.badChecks[0]!.id, "bad");
  assert.equal(file.rules.find((x) => x.id === "bad")!.check, undefined);

  // A pinned severity survives re-measuring and new proposals.
  r.check!.severity = "warning";
  r.check!.pinned = true;
  const again = applyOps(file, [{ op: "update", id: "no-print", codeRefs: ["src/a.py:3"], check: { forbid: "print" } }], ctx).file;
  assert.equal(again.rules.find((x) => x.id === "no-print")!.check!.severity, "warning");
  assert.equal(again.rules.find((x) => x.id === "no-print")!.check!.forbid, "^\\s*print\\(");
});

test("reports: text, GitHub annotations, exit policy", () => {
  const v = checkChange({ path: "src/x.py", added: addedLines("print(1)"), isNew: false }, [noPrint]);
  const s = summarize(v, 2, 1);
  const text = formatText(v, s, "origin/main");
  assert.match(text, /^src\/x\.py\n {5}1 {2}error {4}Use the logger, not print\(\)\. {2}\[no-print\]\n {8}│ print\(1\)/);
  assert.match(text, /1 error, 0 warnings in 2 changed files/);
  assert.match(text, /git push --no-verify/);
  assert.equal(formatGithub(v, s, "x").split("\n")[0], "::error file=src/x.py,line=1,title=ghost%3A no-print::Use the logger, not print().");
  assert.match(formatText([], summarize([], 3, 2), "x"), /✓ 3 changed files pass 2 team rule checks/);
  assert.match(formatText([], summarize([], 3, 0), "x"), /no enforceable team rules yet/);
  assert.equal(shouldFail(s, "error"), true);
  assert.equal(shouldFail(s, "never"), false);
  assert.equal(shouldFail(summarize([{ ...v[0]!, severity: "warning" }], 1, 1), "error"), false);
  assert.equal(shouldFail(summarize([{ ...v[0]!, severity: "warning" }], 1, 1), "warning"), true);
});
