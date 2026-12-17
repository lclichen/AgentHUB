import type { AgentConnector, HubEvent } from "../connectors/types.ts";
import type { TestCase, TestSpec } from "../test-spec.ts";
import { evaluateExpectations, type AssertionResult } from "./assertions.ts";

export type CaseVerdict = "pass" | "fail" | "error" | "needs-human" | "skipped";

export interface TestCaseResult {
  caseId: string;
  verdict: CaseVerdict;
  assertions: AssertionResult[];
  outcome?: string;
  finalText?: string;
  error?: string;
  sessionId?: string;
  durationMs: number;
}

export interface TestSuiteResult {
  suiteName: string;
  verdict: "passed" | "failed" | "needs-human" | "error";
  cases: TestCaseResult[];
}

export interface RunTestSuiteOptions {
  signal?: AbortSignal;
  onEvent?: (event: HubEvent, caseId: string) => void | Promise<void>;
  onCaseComplete?: (result: TestCaseResult) => void | Promise<void>;
}

/**
 * Execute a test spec sequentially through an Agent connector. Assertions are
 * evaluated against normalized events and the connector's final result.
 */
export async function runTestSuite(
  connector: AgentConnector,
  spec: TestSpec,
  options: RunTestSuiteOptions = {},
): Promise<TestSuiteResult> {
  const cases: TestCaseResult[] = [];
  for (const testCase of spec.cases) {
    if (options.signal?.aborted) {
      const skipped: TestCaseResult = { caseId: testCase.id, verdict: "skipped", assertions: [], durationMs: 0, error: "run cancelled" };
      cases.push(skipped);
      await options.onCaseComplete?.(skipped);
      continue;
    }
    const startedAt = Date.now();
    const events: HubEvent[] = [];
    let result: Awaited<ReturnType<AgentConnector["run"]>>;
    try {
      result = await connector.run({
        prompt: testCase.prompt,
        timeoutMs: testCase.timeoutMs,
        uiPolicy: testCase.onUiRequest ?? "deny",
        signal: options.signal,
        onEvent: async (event) => {
          events.push(event);
          await options.onEvent?.(event, testCase.id);
        },
      });
    } catch (error) {
      const failed: TestCaseResult = {
        caseId: testCase.id,
        verdict: "error",
        assertions: [],
        ...(error instanceof Error && error.name === "AbortError" ? { error: "cancelled" } : { error: error instanceof Error ? error.message : String(error) }),
        durationMs: Date.now() - startedAt,
      };
      cases.push(failed);
      await options.onCaseComplete?.(failed);
      continue;
    }
    const evaluation = evaluateExpectations(testCase.expect, {
      outcome: result.outcome,
      finalText: result.finalText,
      error: result.error,
      events,
    });
    const caseResult: TestCaseResult = {
      caseId: testCase.id,
      verdict: evaluation.verdict,
      assertions: evaluation.assertions,
      outcome: result.outcome,
      finalText: result.finalText,
      ...(result.error ? { error: result.error } : {}),
      ...(result.sessionId ? { sessionId: result.sessionId } : {}),
      durationMs: Date.now() - startedAt,
    };
    cases.push(caseResult);
    await options.onCaseComplete?.(caseResult);
  }

  let verdict: TestSuiteResult["verdict"] = "passed";
  if (cases.some((item) => item.verdict === "needs-human")) verdict = "needs-human";
  else if (cases.some((item) => item.verdict === "error")) verdict = "error";
  else if (cases.some((item) => item.verdict === "fail")) verdict = "failed";
  else if (cases.some((item) => item.verdict === "skipped")) verdict = "error";
  return { suiteName: spec.name, verdict, cases };
}

export type { TestCase };
