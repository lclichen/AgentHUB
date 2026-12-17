import type { UiPolicy } from "./connectors/types.ts";

export type ExpectationType =
  | "output_contains"
  | "output_not_contains"
  | "output_matches"
  | "tool_called"
  | "tool_not_called"
  | "no_error"
  | "status";

export interface Expectation {
  type: ExpectationType;
  value?: string;
  pattern?: string;
  tool?: string;
  status?: string;
}

export interface TestCase {
  id: string;
  prompt: string;
  timeoutMs?: number;
  onUiRequest?: UiPolicy;
  expect?: Expectation[];
}

export interface TestSpec {
  schemaVersion: 1;
  name: string;
  description?: string;
  package?: { name: string; version: string };
  cases: TestCase[];
}

const EXPECTATION_TYPES = new Set<ExpectationType>([
  "output_contains",
  "output_not_contains",
  "output_matches",
  "tool_called",
  "tool_not_called",
  "no_error",
  "status",
]);
const UI_POLICIES = new Set<UiPolicy>(["deny", "needs-human", "auto-approve"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface TestSpecValidation {
  ok: boolean;
  spec?: TestSpec;
  problems: string[];
}

export function parseTestSpec(raw: unknown): TestSpecValidation {
  const problems: string[] = [];
  if (!isRecord(raw)) return { ok: false, problems: ["test spec must be a JSON object"] };
  if (raw.schemaVersion !== 1) problems.push("schemaVersion must be 1");
  if (typeof raw.name !== "string" || !raw.name.trim()) problems.push("name is required");
  if (raw.description !== undefined && typeof raw.description !== "string") problems.push("description must be a string");
  if (raw.package !== undefined) {
    if (!isRecord(raw.package) || typeof raw.package.name !== "string" || typeof raw.package.version !== "string") {
      problems.push("package must be { name, version } strings");
    }
  }
  if (!Array.isArray(raw.cases) || raw.cases.length === 0) {
    problems.push("cases must be a non-empty array");
    return { ok: false, problems };
  }
  const seen = new Set<string>();
  raw.cases.forEach((rawCase, index) => {
    const at = `cases[${index}]`;
    if (!isRecord(rawCase)) {
      problems.push(`${at} must be an object`);
      return;
    }
    if (typeof rawCase.id !== "string" || !rawCase.id.trim()) problems.push(`${at}.id is required`);
    else if (seen.has(rawCase.id)) problems.push(`${at}.id is duplicated: ${rawCase.id}`);
    else seen.add(rawCase.id);
    if (typeof rawCase.prompt !== "string" || !rawCase.prompt.trim()) problems.push(`${at}.prompt is required`);
    if (rawCase.timeoutMs !== undefined && (typeof rawCase.timeoutMs !== "number" || rawCase.timeoutMs < 1000)) {
      problems.push(`${at}.timeoutMs must be >= 1000`);
    }
    if (rawCase.onUiRequest !== undefined && !UI_POLICIES.has(rawCase.onUiRequest as UiPolicy)) {
      problems.push(`${at}.onUiRequest must be deny, needs-human, or auto-approve`);
    }
    if (rawCase.expect !== undefined) {
      if (!Array.isArray(rawCase.expect)) {
        problems.push(`${at}.expect must be an array`);
      } else {
        rawCase.expect.forEach((rawExpectation, expectIndex) => {
          const eat = `${at}.expect[${expectIndex}]`;
          if (!isRecord(rawExpectation) || typeof rawExpectation.type !== "string" || !EXPECTATION_TYPES.has(rawExpectation.type as ExpectationType)) {
            problems.push(`${eat}.type is an unsupported expectation`);
            return;
          }
          const type = rawExpectation.type;
          if ((type === "output_contains" || type === "output_not_contains") && typeof rawExpectation.value !== "string") {
            problems.push(`${eat}.value is required for ${type}`);
          }
          if (type === "output_matches" && typeof rawExpectation.pattern !== "string") {
            problems.push(`${eat}.pattern is required for output_matches`);
          }
          if ((type === "tool_called" || type === "tool_not_called") && typeof rawExpectation.tool !== "string") {
            problems.push(`${eat}.tool is required for ${type}`);
          }
          if (type === "status" && typeof rawExpectation.status !== "string") {
            problems.push(`${eat}.status is required for status`);
          }
        });
      }
    }
  });
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, spec: raw as unknown as TestSpec, problems: [] };
}
