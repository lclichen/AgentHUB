import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import JSZip from "jszip";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import { makeTempDir, writeTree } from "./helpers.ts";

const cli = join(process.cwd(), "src", "cli.ts");

function runCli(args: string[]) {
  return spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings=ExperimentalWarning", cli, ...args], {
    encoding: "utf8",
  });
}

test("CLI imports a skill directory, reports JSON, and validates the output", (t) => {
  const temp = makeTempDir();
  t.after(temp.cleanup);
  const source = join(temp.root, "source");
  writeTree(source, {
    "SKILL.md": "---\nname: cli-skill\ndescription: CLI test skill\n---\nBody\n",
  });
  const out = join(temp.root, "out");
  const imported = runCli(["import", source, "--out", out, "--json"]);
  assert.equal(imported.status, 0, imported.stderr);
  const payload = JSON.parse(imported.stdout);
  assert.equal(payload.report.detectedFormat, "agent-skill");
  assert.equal(payload.report.package.name, "cli-skill");
  assert.equal(payload.output, out);

  const detected = runCli(["detect", source]);
  assert.equal(detected.status, 0, detected.stderr);
  assert.equal(detected.stdout.trim(), "agent-skill");

  const validated = runCli(["validate", out, "--json"]);
  assert.equal(validated.status, 0, validated.stderr);
  assert.equal(JSON.parse(validated.stdout).ok, true);

  const strict = runCli(["import", source, "--out", join(temp.root, "strict-out"), "--strict"]);
  assert.equal(strict.status, 1);
});


test("CLI imports a zip archive and validates the extracted bundle", async (t) => {
  const temp = makeTempDir();
  t.after(temp.cleanup);
  const zip = new JSZip();
  zip.file(".claude-plugin/plugin.json", JSON.stringify({ name: "cli-zip", displayName: "CLI Zip", version: "1.0.0", description: "zip test" }));
  zip.file("skills/demo/SKILL.md", ["---", "name: demo", "description: Demo", "---", "Body", ""].join(String.fromCharCode(10)));
  const archive = join(temp.root, "cli-zip.zip");
  writeFileSync(archive, await zip.generateAsync({ type: "nodebuffer" }));
  const out = join(temp.root, "out");
  const imported = runCli(["import", archive, "--out", out, "--json"]);
  assert.equal(imported.status, 0, imported.stderr);
  const payload = JSON.parse(imported.stdout);
  assert.equal(payload.report.detectedFormat, "claude-plugin");
  assert.equal(payload.report.package.name, "cli-zip");
  const validated = runCli(["validate", out, "--json"]);
  assert.equal(validated.status, 0, validated.stderr);
  assert.equal(JSON.parse(validated.stdout).ok, true);
});
