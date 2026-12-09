import { test } from "node:test";
import assert from "node:assert/strict";
import { deriveGlobs, matchAny, matchGlob, normalizePath } from "../src/glob.ts";

test("normalizes Windows and ./ paths", () => {
  assert.equal(normalizePath("src\\api\\user.ts"), "src/api/user.ts");
  assert.equal(normalizePath("./src/a.ts"), "src/a.ts");
});

test("** matches any depth, including zero", () => {
  assert.ok(matchGlob("src/api/user.ts", "src/api/**"));
  assert.ok(matchGlob("src/api/v1/deep/user.ts", "src/api/**"));
  assert.ok(matchGlob("src/api/user.ts", "src/**/user.ts"));
  assert.ok(matchGlob("src/user.ts", "src/**/user.ts"));
  assert.ok(!matchGlob("lib/api/user.ts", "src/api/**"));
  assert.ok(matchGlob("anything/at/all.md", "**"));
});

test("* does not cross directories", () => {
  assert.ok(matchGlob("src/a.ts", "src/*.ts"));
  assert.ok(!matchGlob("src/x/a.ts", "src/*.ts"));
});

test("slash-less patterns match basenames anywhere", () => {
  assert.ok(matchGlob("src/deep/a.test.ts", "*.test.ts"));
  assert.ok(matchGlob("a.test.ts", "*.test.ts"));
  assert.ok(!matchGlob("src/a.ts", "*.test.ts"));
});

test("braces, classes and ?", () => {
  assert.ok(matchGlob("src/a.tsx", "src/**/*.{ts,tsx}"));
  assert.ok(matchGlob("src/a.ts", "src/**/*.{ts,tsx}"));
  assert.ok(!matchGlob("src/a.js", "src/**/*.{ts,tsx}"));
  assert.ok(matchGlob("v1.py", "v[0-9].py"));
  assert.ok(!matchGlob("vx.py", "v[!x].py"));
  assert.ok(matchGlob("a1.py", "a?.py"));
  assert.ok(!matchGlob("src/a.ts", "src/{api,lib}/**"));
  assert.ok(matchGlob("src/lib/x/a.ts", "src/{api,lib}/**"));
});

test("special regex chars are escaped", () => {
  assert.ok(matchGlob("src/a+b.ts", "src/a+b.ts"));
  assert.ok(!matchGlob("src/aab.ts", "src/a+b.ts"));
  assert.ok(matchGlob("src/(x).ts", "src/(x).ts"));
});

test("trailing slash means directory contents", () => {
  assert.ok(matchGlob("docs/a/b.md", "docs/"));
});

test("matchAny handles Windows paths", () => {
  assert.ok(matchAny("src\\api\\user.ts", ["lib/**", "src/api/**"]));
});

test("deriveGlobs groups by directory and extension", () => {
  assert.deepEqual(deriveGlobs(["src/api/a.ts", "src/api/v1/b.ts"]), ["src/api/**/*.ts"]);
  assert.deepEqual(deriveGlobs(["src/api/a.ts", "src/api/b.py"]), ["src/api/**"]);
  assert.deepEqual(deriveGlobs([]), ["**"]);
  assert.deepEqual(deriveGlobs(["a.py"]), ["**/*.py"]);
  assert.deepEqual(deriveGlobs(["a/x.py", "b/x.py", "c/x.py", "d/x.py", "e/x.py"]), ["**/*.py"]);
});
