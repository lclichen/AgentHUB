import type { HubEvent } from "../connectors/types.ts";
import type { Expectation } from "../test-spec.ts";
import type { ConnectorRunResult } from "../connectors/types.ts";

export interface CaseObservation {
  outcome: ConnectorRunResult["outcome"];
  finalText: string;
  error?: string;
  events: HubEvent[];
}

export interface AssertionResult {
  type: string;
  target?: string;
  passed: boolean;
  message: string;
}

export interface EvaluationResult {
  verdict: "pass" | "fail" | "needs-human" | "error";
  assertions: AssertionResult[];
}

function toolNames(events: HubEvent[]): string[] {
  return events.filter((event): event is Extract<HubEvent, { type: "tool.call" }> => event.type === "tool.call").map((event) => event.toolName);
}

export function evaluateExpectations(expectations: Expectation[] | undefined, observation: CaseObservation): EvaluationResult {
  const assertions: AssertionResult[] = [];
  const tools = toolNames(observation.events);
  for (const expectation of expectations ?? []) {
    let passed = false;
    let message = "";
    switch (expectation.type) {
      case "output_contains":
        passed = observation.finalText.includes(expectation.value ?? "");
        message = passed
          ? `output contains ${JSON.stringify(expectation.value)}`
          : `output does not contain ${JSON.stringify(expectation.value)}`;
        break;
      case "output_not_contains":
        passed = !observation.finalText.includes(expectation.value ?? "");
        message = passed
          ? `output does not contain ${JSON.stringify(expectation.value)}`
          : `output unexpectedly contains ${JSON.stringify(expectation.value)}`;
        break;
      case "output_matches": {
        try {
          const regex = new RegExp(expectation.pattern ?? "");
          passed = regex.test(observation.finalText);
          message = passed ? `output matches /${expectation.pattern}/` : `output does not match /${expectation.pattern}/`;
        } catch (error) {
          passed = false;
          message = `invalid pattern: ${error instanceof Error ? error.message : String(error)}`;
        }
        break;
      }
      case "tool_called":
        passed = tools.includes(expectation.tool ?? "");
        message = passed ? `tool ${expectation.tool} was called` : `tool ${expectation.tool} was not called (calls: ${tools.join(", ") || "none"})`;
        break;
      case "tool_not_called":
        passed = !tools.includes(expectation.tool ?? "");
        message = passed ? `tool ${expectation.tool} was not called` : `tool ${expectation.tool} was unexpectedly called`;
        break;
      case "no_error": {
        const errorEvent = observation.events.some((event) => event.type === "run.error");
        passed = observation.outcome === "succeeded" && !observation.error && !errorEvent;
        message = passed ? "run completed without error" : `run outcome=${observation.outcome}${observation.error ? ` (${observation.error})` : ""}`;
        break;
      }
      case "status":
        passed = observation.outcome === expectation.status;
        message = passed ? `status is ${expectation.status}` : `status is ${observation.outcome}, expected ${expectation.status}`;
        break;
      default:
        passed = false;
        message = `unsupported expectation type: ${String(expectation.type)}`;
    }
    assertions.push({
      type: expectation.type,
      ...(expectation.tool ? { target: expectation.tool } : expectation.value ? { target: expectation.value } : expectation.pattern ? { target: expectation.pattern } : {}),
      passed,
      message,
    });
  }

  if (observation.outcome === "needs-human") {
    return { verdict: "needs-human", assertions };
  }
  if (observation.outcome === "failed" || observation.outcome === "cancelled") {
    return { verdict: "error", assertions };
  }
  const allPassed = assertions.every((assertion) => assertion.passed);
  return { verdict: allPassed ? "pass" : "fail", assertions };
}
