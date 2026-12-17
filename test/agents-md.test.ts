import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { importDirectory, writeBundleDraft } from "../src/importer/index.ts";
import { validateBundleDirectory } from "../src/validate.ts";
import { makeTempDir, writeTree } from "./helpers.ts";

test("imports AGENTS.md and reports nested instruction files as unsupported", (t) => {
  const temp = makeTempDir();
  t.after(temp.cleanup);
  writeTree(temp.root, {
    "AGENTS.md": "# Project rules\n\nUse 用户 in docs.\n",
    "packages/web/AGENTS.md": "# nested\n",
    "unrelated.txt": "x",
  });
  const result = importDirectory(temp.root);
  assert.equal(result.report.detectedFormat, "agents-md");
  assert.equal(result.draft.package.name, temp.root.split(/[\\/]/).pop());
  assert.equal(result.draft.package.description, "Project rules");
  assert.equal(result.draft.files.length, 1);
  assert.equal(result.draft.files[0].path, "AGENTS.md");
  assert.ok(result.report.unsupported.some((entry) => entry.path === "packages/web/AGENTS.md"));
  assert.ok(result.report.unsupported.some((entry) => entry.path === "unrelated.txt"));

  const out = join(temp.root, "bundle-out");
  writeBundleDraft(result.draft, out);
  const validation = validateBundleDirectory(out);
  assert.equal(validation.ok, true, validation.problems.join("; "));
});

