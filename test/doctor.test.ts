import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderDoctor, runDoctor } from "../src/doctor.ts";

test("renders a verdict, a table and fixes", () => {
  const md = renderDoctor([
    { name: "Node.js", status: "ok", detail: "v24" },
    { name: "GitHub login", status: "fail", detail: "not logged in", fix: "Run `gh auth login`." },
    { name: "Team rules", status: "warn", detail: "none | yet", fix: "Run `/ghost:learn`." },
  ]);
  assert.match(md, /\*\*1 problem\*\* must be fixed, 1 warning/);
  assert.match(md, /\| ❌ \| GitHub login \| not logged in \|/);
  assert.match(md, /none \\\| yet/);
  assert.match(md, /- \*\*GitHub login:\*\* Run `gh auth login`\./);
});

test("all good verdict", () => {
  assert.match(renderDoctor([{ name: "Node.js", status: "ok", detail: "v24" }]), /All good/);
});

test("outside a git repository it stops with a clear failure", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ghost-doctor-"));
  const checks = await runDoctor(dir);
  const repo = checks.find((c) => c.name === "Repository");
  assert.equal(repo?.status, "fail");
  assert.equal(checks.at(-1)?.name, "Repository");
});
