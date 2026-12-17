import assert from "node:assert/strict";
import test from "node:test";
import { FakeConnector } from "../src/connectors/fake.ts";
import { evaluateExpectations } from "../src/tests/assertions.ts";
import { runTestSuite } from "../src/tests/runner.ts";
import { parseTestSpec } from "../src/test-spec.ts";

test("parseTestSpec validates and accepts a suite", () => {
  const good = parseTestSpec({
    schemaVersion: 1,
    name: "smoke",
    cases: [
      {
        id: "one",
        prompt: "TOOL check",
        expect: [
          { type: "output_contains", value: "fake:" },
          { type: "tool_called", tool: "read" },
          { type: "no_error" },
        ],
      },
    ],
  });
  assert.equal(good.ok, true);
  const bad = parseTestSpec({
    schemaVersion: 1,
    name: "bad",
    cases: [{ id: "one", prompt: "", expect: [{ type: "tool_called" }, { type: "unknown" }] }],
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.problems.some((problem) => problem.includes("prompt")));
  assert.ok(bad.problems.some((problem) => problem.includes("tool_called")));
  assert.ok(bad.problems.some((problem) => problem.includes("unsupported expectation")));
});

test("evaluateExpectations checks output, tools and failures", () => {
  const base = {
    outcome: "succeeded" as const,
    finalText: "hello world",
    events: [
      { type: "tool.call" as const, toolName: "read", toolCallId: "1" },
      { type: "tool.result" as const, toolCallId: "1", toolName: "read" },
    ],
  };
  const pass = evaluateExpectations(
    [
      { type: "output_contains", value: "world" },
      { type: "output_not_contains", value: "nope" },
      { type: "output_matches", pattern: "^hello" },
      { type: "tool_called", tool: "read" },
      { type: "tool_not_called", tool: "bash" },
      { type: "no_error" },
    ],
    base,
  );
  assert.equal(pass.verdict, "pass");
  assert.ok(pass.assertions.every((assertion) => assertion.passed));

  const fail = evaluateExpectations([{ type: "tool_called", tool: "bash" }], base);
  assert.equal(fail.verdict, "fail");

  const needsHuman = evaluateExpectations([], { outcome: "needs-human", finalText: "", events: [] });
  assert.equal(needsHuman.verdict, "needs-human");
  const error = evaluateExpectations([], { outcome: "failed", finalText: "", error: "boom", events: [] });
  assert.equal(error.verdict, "error");
});

test("runTestSuite runs cases sequentially with FakeConnector", async () => {
  const parsed = parseTestSpec({
    schemaVersion: 1,
    name: "smoke",
    cases: [
      {
        id: "tool",
        prompt: "TOOL list",
        expect: [
          { type: "output_contains", value: "fake: TOOL list" },
          { type: "tool_called", tool: "read" },
          { type: "no_error" },
        ],
      },
      {
        id: "ui",
        prompt: "NEEDS_UI confirm",
        expect: [{ type: "status", status: "needs-human" }],
      },
    ],
  });
  assert.equal(parsed.ok, true);
  const events: Array<{ type: string; caseId: string }> = [];
  const result = await runTestSuite(new FakeConnector(), parsed.spec!, {
    onEvent: (event, caseId) => {
      events.push({ type: event.type, caseId });
    },
  });
  assert.equal(result.verdict, "needs-human");
  assert.equal(result.cases.length, 2);
  assert.equal(result.cases[0].verdict, "pass");
  assert.equal(result.cases[1].verdict, "needs-human");
  assert.ok(events.some((event) => event.caseId === "tool" && event.type === "assistant.message"));
  assert.ok(events.some((event) => event.caseId === "ui" && event.type === "ui.request"));
});
