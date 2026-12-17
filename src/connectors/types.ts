export type RunPurpose = "invoke" | "assistant" | "runtime-test" | "fix";
export type UiPolicy = "deny" | "needs-human" | "auto-approve";

export type HubEvent =
  | { type: "run.status"; status: "running" | "settled" | "error"; detail?: string }
  | { type: "assistant.delta"; text: string }
  | { type: "assistant.message"; text: string }
  | { type: "tool.call"; toolName: string; toolCallId: string; input?: unknown }
  | { type: "tool.result"; toolCallId: string; toolName?: string; output?: unknown; isError?: boolean }
  | { type: "ui.request"; requestId: string; method: string; action: "denied" | "approved" | "needs-human" | "ignored"; payload?: unknown }
  | { type: "usage"; usage: unknown }
  | { type: "run.error"; message: string; code?: string }
  | {
      type: "run.completed";
      outcome: "succeeded" | "failed" | "cancelled" | "needs-human";
      summary?: string;
    };

export interface ConnectorConfig {
  id: string;
  kind: string;
  baseUrl: string;
  apiKey: string;
  defaultProjectId?: string | null;
  defaultMode?: string | null;
  limits?: Record<string, unknown>;
}

export interface ConnectorTestResult {
  ok: boolean;
  checkedAt: string;
  version?: string;
  projectId?: string;
  mode?: string;
  product?: unknown;
  project?: unknown;
  allowedCommands?: string[];
  expiresAt?: number;
  error?: string;
  code?: string;
  status?: number;
}

export interface ConnectorRunInput {
  prompt: string;
  timeoutMs?: number;
  uiPolicy?: UiPolicy;
  signal?: AbortSignal;
  onSession?: (sessionId: string) => void | Promise<void>;
  onEvent?: (event: HubEvent) => void | Promise<void>;
}

export interface ConnectorRunResult {
  outcome: "succeeded" | "failed" | "cancelled" | "needs-human";
  finalText: string;
  sessionId?: string;
  error?: string;
}

export interface AgentConnector {
  readonly kind: string;
  testConnection(): Promise<ConnectorTestResult>;
  run(input: ConnectorRunInput): Promise<ConnectorRunResult>;
}

export class ConnectorError extends Error {
  status?: number;
  code?: string;
  body?: unknown;

  constructor(message: string, options: { status?: number; code?: string; body?: unknown } = {}) {
    super(message);
    this.name = "ConnectorError";
    this.status = options.status;
    this.code = options.code;
    this.body = options.body;
  }
}
