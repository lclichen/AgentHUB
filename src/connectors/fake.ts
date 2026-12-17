import type {
  AgentConnector,
  ConnectorConfig,
  ConnectorRunInput,
  ConnectorRunResult,
  ConnectorTestResult,
  HubEvent,
} from "./types.ts";

export interface FakeConnectorOptions {
  config?: Partial<ConnectorConfig>;
  /** Override testConnection result pieces. */
  health?: Partial<ConnectorTestResult>;
  /** Scripted final reply. Return undefined to use the default "fake: <prompt>". */
  respond?: (input: ConnectorRunInput, emit: (event: HubEvent) => void) => Promise<string | undefined> | string | undefined;
  toolName?: string;
}

/** Deterministic in-process connector for tests and offline demos. */
export class FakeConnector implements AgentConnector {
  readonly kind = "fake";
  private readonly options: FakeConnectorOptions;

  constructor(options: FakeConnectorOptions = {}) {
    this.options = options;
  }

  async testConnection(): Promise<ConnectorTestResult> {
    return {
      ok: true,
      checkedAt: new Date().toISOString(),
      version: "fake",
      projectId: this.options.config?.defaultProjectId ?? "fake-project",
      allowedCommands: ["*"],
      ...this.options.health,
    };
  }

  async run(input: ConnectorRunInput): Promise<ConnectorRunResult> {
    const emit = (event: HubEvent): void => {
      void input.onEvent?.(event);
    };
    const sessionId = "fake-session-" + Math.random().toString(36).slice(2, 8);
    await input.onSession?.(sessionId);
    if (input.signal?.aborted) {
      emit({ type: "run.completed", outcome: "cancelled" });
      return { outcome: "cancelled", finalText: "", sessionId };
    }
    emit({ type: "run.status", status: "running" });
    const prompt = input.prompt;
    if (prompt.includes("NEEDS_UI")) {
      emit({ type: "ui.request", requestId: "fake-ui-1", method: "confirm", action: "needs-human" });
      emit({ type: "run.completed", outcome: "needs-human", summary: "fake requested human input" });
      return { outcome: "needs-human", finalText: "", sessionId, error: "fake requested human input" };
    }
    if (prompt.includes("TOOL")) {
      const toolCallId = "fake-call-1";
      const toolName = this.options.toolName ?? "read";
      emit({ type: "tool.call", toolName, toolCallId, input: { path: "README.md" } });
      emit({ type: "tool.result", toolCallId, toolName, output: { content: "fake tool output" } });
    }
    if (prompt.includes("FAIL")) {
      emit({ type: "run.error", message: "fake failure", code: "fake_failure" });
      emit({ type: "run.completed", outcome: "failed", summary: "fake failure" });
      return { outcome: "failed", finalText: "", sessionId, error: "fake failure" };
    }
    if (this.options.respond) {
      const custom = await this.options.respond(input, emit);
      if (custom !== undefined) {
        emit({ type: "assistant.message", text: custom });
        emit({ type: "run.status", status: "settled" });
        emit({ type: "run.completed", outcome: "succeeded", summary: custom.slice(0, 200) });
        return { outcome: "succeeded", finalText: custom, sessionId };
      }
    }
    const text = `fake: ${prompt}`;
    emit({ type: "assistant.message", text });
    emit({ type: "run.status", status: "settled" });
    emit({ type: "run.completed", outcome: "succeeded", summary: text.slice(0, 200) });
    return { outcome: "succeeded", finalText: text, sessionId };
  }
}
