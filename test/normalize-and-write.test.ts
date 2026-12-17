import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { normalizeBundleName, normalizeTags, normalizeVersion } from "../src/importer/normalize.ts";
import { writeBundleDraft } from "../src/importer/write.ts";
import { validateBundleDirectory } from "../src/validate.ts";
import { makeTempDir, writeTree } from "./helpers.ts";

test("normalizes external names and metadata to pi-web bundle rules", () => {
  assert.deepEqual(normalizeBundleName("Acme Review Plugin"), { name: "Acme-Review-Plugin", changed: true });
  assert.deepEqual(normalizeBundleName("already-good_1.0"), { name: "already-good_1.0", changed: false });
  assert.equal(normalizeBundleName("!!!").name, "pkg");
  assert.equal(normalizeBundleName("").name, "pkg");
  assert.equal(normalizeTags([" a ", "a", "", "b"])?.length, 2);
  assert.equal(normalizeTags(Array.from({ length: 25 }, (_, index) => `t${index}`))?.length, 20);
  assert.deepEqual(normalizeVersion(undefined), {
    version: "0.0.0",
    warning: "未声明 version，已按 pi-web 约定填为 0.0.0",
  });
  assert.equal(normalizeVersion("v1.2.3").version, "1.2.3");
  assert.ok(normalizeVersion("rolling").warning);
});

test("writeBundleDraft rejects traversal and duplicate paths before writing", (t) => {
  const temp = makeTempDir();
  t.after(temp.cleanup);
  const base = {
    format: "mcp-config" as const,
    package: { name: "demo", title: "Demo", version: "1.0.0" },
  };
  assert.throws(
    () =>
      writeBundleDraft(
        { ...base, files: [{ path: "../escape.txt", content: "x" }] },
        join(temp.root, "out-a"),
      ),
    /unsafe bundle path/,
  );
  assert.equal(existsSync(join(temp.root, "out-a")), false);
  assert.throws(
    () =>
      writeBundleDraft(
        {
          ...base,
          files: [
            { path: ".pi/a.txt", content: "a" },
            { path: ".pi/a.txt", content: "b" },
          ],
        },
        join(temp.root, "out-b"),
      ),
    /duplicate bundle path/,
  );
  assert.throws(
    () =>
      writeBundleDraft(
        { ...base, files: [{ path: ".pi/bundle.json", content: "{}" }] },
        join(temp.root, "out-c"),
      ),
    /must not contain \.pi\/bundle\.json/,
  );
});

test("validateBundleDirectory catches denied paths and missing declaration", (t) => {
  const temp = makeTempDir();
  t.after(temp.cleanup);
  writeTree(temp.root, {
    "auth.json": "{}",
    ".pi/mcp.json": "{\"mcpServers\":{}}",
    ".pi/bundles/slot/x.txt": "x",
    "src/index.ts": "x",
  });
  const invalid = validateBundleDirectory(temp.root);
  assert.equal(invalid.ok, false);
  assert.ok(invalid.problems.some((problem) => problem.includes("missing .pi/bundle.json")));

  writeTree(temp.root, {
    ".pi/bundle.json": JSON.stringify({ name: "demo", title: "Demo", version: "1.0.0" }),
  });
  const withDeclaration = validateBundleDirectory(temp.root);
  assert.equal(withDeclaration.ok, false);
  assert.ok(withDeclaration.problems.some((problem) => problem.includes("auth.json")));
  assert.ok(withDeclaration.problems.some((problem) => problem.includes(".pi/bundles/slot/x.txt")));
  assert.ok(withDeclaration.problems.some((problem) => problem.includes("src/index.ts")));

  const clean = join(temp.root, "clean");
  writeTree(clean, {
    ".pi/bundle.json": JSON.stringify({ name: "demo", title: "Demo", version: "1.0.0" }),
    ".pi/skills/x/SKILL.md": "---\nname: x\ndescription: x\n---\n",
    "AGENTS.md": "ok",
    "readme.md": "ok",
  });
  const ok = validateBundleDirectory(clean);
  assert.equal(ok.ok, true, ok.problems.join("; "));
});
