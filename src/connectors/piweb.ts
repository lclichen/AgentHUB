import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  ConnectorError,
  type AgentConnector,
  type ConnectorConfig,
  type ConnectorRunInput,
  type ConnectorRunResult,
  type ConnectorTestResult,
  type HubEvent,
  type UiPolicy,
} from "./types.ts";

interface EmbedAuthBody {
  token?: unknown;
  expiresAt?: unknown;
  product?: unknown;
  project?: unknown;
  allowedCommands?: unknown;
  configUpdateAvailable?: unknown;
}

interface CachedToken {
  token: string;
  expiresAt: number;
  auth: EmbedAuthBody;
}

const ACTIONABLE_UI_METHODS = new Set(["select", "confirm", "input", "editor"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageText(message: unknown): string {
  if (!isRecord(message)) return "";
  const content = message.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        if (typeof block === "string") return block;
        if (isRecord(block) && block.type === "text" && typeof block.text === "string") return block.text;
        return "";
      })
      .join("");
  }
  return "";
}

function trimBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

function errorFromResponse(status: number, body: unknown, fallback: string): ConnectorError {
  const record = isRecord(body) ? body : {};
  const message =
    (typeof record.error === "string" && record.error) ||
    (typeof record.message === "string" && record.message) ||
    `${fallback} (HTTP ${status})`;
  const code = typeof record.code === "string" ? record.code : undefined;
  return new ConnectorError(message, { status, code, body });
}

/**
 * pi-web Agent connector (MVP via the embed auth channel).
 *
 * Flow: exchange platform `sk_` + projectId at `/api/embed/auth` for an
 * in-memory `emba_` token → create a session with `/api/agent/new`
 * (`ensure_session`) → subscribe to `/api/agent/[id]/events` before prompting →
 * POST `/api/agent/[id]` `{type:"prompt"}` → normalize SSE events → optionally
 * `{type:"abort"}` on cancel/timeout. It never uses `set_tools`/`fork`, which
 * embed tokens reject.
 */
export class PiWebConnector implements AgentConnector {
  readonly kind = "pi-web";
  private readonly config: ConnectorConfig;
  private cachedToken?: CachedToken;

  constructor(config: ConnectorConfig) {
    this.config = { ...config, baseUrl: trimBaseUrl(config.baseUrl) };
  }

  private tokenCacheKey(): string {
    return createHash("sha256")
      .update(`${this.config.baseUrl}\0${this.config.defaultProjectId ?? ""}\0${this.config.apiKey}`)
      .digest("hex")
      .slice(0, 16);
  }

  private url(path: string): string {
    return `${this.config.baseUrl}${path}`;
  }

  private requireBasics(): void {
    let parsed: URL;
    try {
      parsed = new URL(this.config.baseUrl);
    } catch {
      throw new ConnectorError("baseUrl is not a valid URL", { code: "invalid_base_url" });
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new ConnectorError("baseUrl must use http or https", { code: "invalid_base_url" });
    }
    if (parsed.username || parsed.password) {
      throw new ConnectorError("baseUrl must not contain credentials", { code: "invalid_base_url" });
    }
    if (!this.config.apiKey.trim()) throw new ConnectorError("API key is required", { code: "api_key_missing" });
    if (!this.config.defaultProjectId?.trim()) {
      throw new ConnectorError("projectId is required for a pi-web connection", { code: "project_required" });
    }
  }

  private async exchangeToken(signal?: AbortSignal): Promise<CachedToken> {
    this.requireBasics();
    if (this.cachedToken && this.cachedToken.expiresAt > Date.now() + 10_000) return this.cachedToken;
    let res: Response;
    try {
      res = await fetch(this.url("/api/embed/auth"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: this.config.defaultProjectId, apiKey: this.config.apiKey }),
        signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") throw error;
      throw new ConnectorError(`pi-web is unreachable: ${error instanceof Error ? error.message : String(error)}`, {
        code: "unreachable",
      });
    }
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (!res.ok) throw errorFromResponse(res.status, body, "pi-web embed auth failed");
    if (!isRecord(body) || typeof body.token !== "string") {
      throw new ConnectorError("pi-web embed auth returned no token", { code: "embed_auth_invalid", body });
    }
    const expiresAt =
      typeof body.expiresAt === "number" && Number.isFinite(body.expiresAt)
        ? body.expiresAt
        : Date.now() + 10 * 60 * 1000;
    this.cachedToken = { token: body.token, expiresAt, auth: body as EmbedAuthBody };
    return this.cachedToken;
  }

  private async authedFetch(path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<unknown> {
    let retried = false;
    for (;;) {
      const cached = await this.exchangeToken(signal);
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${cached.token}`);
      let res: Response;
      try {
        res = await fetch(this.url(path), { ...init, headers, signal });
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") throw error;
        throw new ConnectorError(`pi-web request failed: ${error instanceof Error ? error.message : String(error)}`, {
          code: "request_failed",
        });
      }
      const text = await res.text();
      let body: unknown = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = text || null;
      }
      if (res.status === 401 && !retried) {
        // In-memory embed tokens die when pi-web restarts or expires; re-exchange once.
        this.cachedToken = undefined;
        retried = true;
        continue;
      }
      if (!res.ok) throw errorFromResponse(res.status, body, `pi-web ${path} failed`);
      return body;
    }
  }

  private async sendJson(path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    return this.authedFetch(
      path,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
      signal,
    );
  }

  async testConnection(): Promise<ConnectorTestResult> {
    const checkedAt = new Date().toISOString();
    try {
      this.cachedToken = undefined;
      const token = await this.exchangeToken();
      await this.authedFetch("/api/models", { method: "GET" });
      return {
        ok: true,
        checkedAt,
        projectId: String(this.config.defaultProjectId ?? ""),
        ...(isRecord(token.auth.product) ? { product: token.auth.product } : {}),
        ...(isRecord(token.auth.project) ? { project: token.auth.project } : {}),
        ...(Array.isArray(token.auth.allowedCommands)
          ? { allowedCommands: token.auth.allowedCommands.filter((item): item is string => typeof item === "string") }
          : {}),
        expiresAt: token.expiresAt,
      };
    } catch (error) {
      const err = error instanceof ConnectorError ? error : new ConnectorError(error instanceof Error ? error.message : String(error));
      return {
        ok: false,
        checkedAt,
        error: err.message,
        ...(err.code ? { code: err.code } : {}),
        ...(err.status !== undefined ? { status: err.status } : {}),
      };
    }
  }

  async run(input: ConnectorRunInput): Promise<ConnectorRunResult> {
    const timeoutMs = Math.min(60 * 60 * 1000, Math.max(1000, input.timeoutMs ?? 5 * 60 * 1000));
    const uiPolicy: UiPolicy = input.uiPolicy ?? "deny";
    let sessionId: string | undefined;
    let finalText = "";
    let error: string | undefined;
    let cancelled = false;
    let timedOut = false;
    let needsHuman = false;
    let failed = false;
    let promptDone = false;
    let terminalResolved = false;
    let resolveTerminal!: (reason: string) => void;
    const terminal = new Promise<string>((resolve) => {
      resolveTerminal = resolve;
    });
    const finishTerminal = (reason: string): void => {
      if (terminalResolved) return;
      terminalResolved = true;
      resolveTerminal(reason);
    };
    const emit = async (event: HubEvent): Promise<void> => {
      try {
        await input.onEvent?.(event);
      } catch {
        // Event consumers must not break the agent run.
      }
    };
    const streamController = new AbortController();
    let readerTask: Promise<void> | undefined;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    let overallTimer: ReturnType<typeof setTimeout> | undefined;
    let abortInFlight: Promise<void> | undefined;

    const sendAbort = (): Promise<void> => {
      if (!sessionId) return Promise.resolve();
      if (!abortInFlight) {
        abortInFlight = this.sendJson(`/api/agent/${encodeURIComponent(sessionId)}`, { type: "abort" })
          .then(() => undefined)
          .catch(() => undefined);
      }
      return abortInFlight;
    };
    const scheduleGrace = (): void => {
      if (graceTimer) clearTimeout(graceTimer);
      graceTimer = setTimeout(() => finishTerminal("prompt_done"), 600);
      graceTimer.unref?.();
    };
    const onExternalAbort = (): void => {
      cancelled = true;
      streamController.abort();
      void sendAbort();
      finishTerminal("cancelled");
    };

    const handleUiRequest = async (event: Record<string, unknown>): Promise<void> => {
      const id = typeof event.id === "string" ? event.id : undefined;
      const method = typeof event.method === "string" ? event.method : "unknown";
      if (!id) return;
      if (method === "custom") {
        needsHuman = true;
        await emit({ type: "ui.request", requestId: id, method, action: "needs-human", payload: event });
        await sendAbort();
        finishTerminal("needs-human");
        return;
      }
      if (!ACTIONABLE_UI_METHODS.has(method)) {
        await emit({ type: "ui.request", requestId: id, method, action: "ignored", payload: event });
        return;
      }
      if (uiPolicy === "needs-human") {
        needsHuman = true;
        await emit({ type: "ui.request", requestId: id, method, action: "needs-human", payload: event });
        await this.sendJson(`/api/agent/${encodeURIComponent(sessionId!)}`, {
          type: "extension_ui_response",
          id,
          cancelled: true,
        }).catch(() => undefined);
        await sendAbort();
        finishTerminal("needs-human");
        return;
      }
      if (uiPolicy === "auto-approve" && (method === "confirm" || method === "select")) {
        const response: Record<string, unknown> =
          method === "confirm"
            ? { type: "extension_ui_response", id, confirmed: true }
            : {
                type: "extension_ui_response",
                id,
                value: Array.isArray(event.options) && event.options.length > 0 ? String(event.options[0]) : "",
              };
        await this.sendJson(`/api/agent/${encodeURIComponent(sessionId!)}`, response).catch(() => undefined);
        await emit({ type: "ui.request", requestId: id, method, action: "approved", payload: event });
        return;
      }
      await this.sendJson(`/api/agent/${encodeURIComponent(sessionId!)}`, {
        type: "extension_ui_response",
        id,
        cancelled: true,
      }).catch(() => undefined);
      await emit({ type: "ui.request", requestId: id, method, action: "denied", payload: event });
    };

    const handleEvent = async (event: Record<string, unknown>): Promise<void> => {
      const type = typeof event.type === "string" ? event.type : "";
      switch (type) {
        case "connected":
          return;
        case "heartbeat":
          return;
        case "agent_start":
          await emit({ type: "run.status", status: "running" });
          return;
        case "message_update": {
          const update = isRecord(event.assistantMessageEvent) ? event.assistantMessageEvent : undefined;
          const delta = update && update.type === "text_delta" && typeof update.delta === "string" ? update.delta : undefined;
          if (delta) await emit({ type: "assistant.delta", text: delta });
          return;
        }
        case "message_end": {
          const message = isRecord(event.message) ? event.message : undefined;
          if (message?.role === "assistant") {
            const text = messageText(message);
            if (text) {
              finalText = text;
              await emit({ type: "assistant.message", text });
            }
            if (message.usage !== undefined) await emit({ type: "usage", usage: message.usage });
          }
          return;
        }
        case "tool_execution_start": {
          const toolName = typeof event.toolName === "string" ? event.toolName : "unknown";
          const toolCallId = typeof event.toolCallId === "string" ? event.toolCallId : "";
          await emit({ type: "tool.call", toolName, toolCallId, input: event.args });
          return;
        }
        case "tool_execution_end": {
          const toolCallId = typeof event.toolCallId === "string" ? event.toolCallId : "";
          await emit({
            type: "tool.result",
            toolCallId,
            ...(typeof event.toolName === "string" ? { toolName: event.toolName } : {}),
            output: event.result,
            ...(event.isError === true ? { isError: true } : {}),
          });
          return;
        }
        case "extension_ui_request":
          await handleUiRequest(event);
          return;
        case "prompt_done":
          if (event.aborted === true) cancelled = true;
          promptDone = true;
          await emit({ type: "run.status", status: "settled" });
          if (event.subagentsActive !== true) scheduleGrace();
          return;
        case "agent_settled":
          if (event.aborted === true) cancelled = true;
          await emit({ type: "run.status", status: "settled" });
          finishTerminal("settled");
          return;
        case "prompt_error": {
          const message = typeof event.errorMessage === "string" ? event.errorMessage : "prompt error";
          error ??= message;
          failed = true;
          await emit({ type: "run.error", message, code: "prompt_error" });
          finishTerminal("error");
          return;
        }
        case "startup_error": {
          const message = typeof event.errorMessage === "string" ? event.errorMessage : "session startup error";
          error ??= message;
          failed = true;
          await emit({ type: "run.error", message, code: "startup_error" });
          finishTerminal("error");
          return;
        }
        case "session_ended":
        case "session_shutdown":
          if (!promptDone) {
            error ??= "pi-web session ended before the prompt settled";
            failed = true;
          }
          finishTerminal(promptDone ? "settled" : "error");
          return;
        default:
          return;
      }
    };

    try {
      if (input.signal?.aborted) {
        cancelled = true;
        throw new ConnectorError("run cancelled before start", { code: "cancelled" });
      }
      input.signal?.addEventListener("abort", onExternalAbort, { once: true });
      overallTimer = setTimeout(() => {
        timedOut = true;
        error ??= `run timed out after ${timeoutMs} ms`;
        void sendAbort();
        streamController.abort();
        finishTerminal("timeout");
      }, timeoutMs);
      overallTimer.unref?.();

      const created = await this.sendJson(
        "/api/agent/new",
        {
          type: "ensure_session",
          projectId: this.config.defaultProjectId,
          ...(this.config.defaultMode ? { mode: this.config.defaultMode } : {}),
        },
        input.signal,
      );
      if (!isRecord(created)) throw new ConnectorError("pi-web returned an invalid session response");
      if (created.success === false) throw errorFromResponse(200, created, "pi-web could not create a session");
      if (typeof created.sessionId !== "string" || !created.sessionId) {
        throw new ConnectorError("pi-web did not return a sessionId", { code: "no_session_id" });
      }
      sessionId = created.sessionId;
      await input.onSession?.(sessionId);

      const cached = await this.exchangeToken(input.signal);
      const sseUrl = this.url(`/api/agent/${encodeURIComponent(sessionId)}/events`);
      let sseRes: Response;
      try {
        sseRes = await fetch(sseUrl, {
          headers: { Authorization: `Bearer ${cached.token}`, Accept: "text/event-stream" },
          signal: streamController.signal,
        });
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") throw error;
        throw new ConnectorError(`cannot open pi-web events stream: ${error instanceof Error ? error.message : String(error)}`, {
          code: "sse_failed",
        });
      }
      if (!sseRes.ok) {
        const text = await sseRes.text().catch(() => "");
        let body: unknown = text;
        try {
          body = JSON.parse(text);
        } catch {
          // keep text
        }
        throw errorFromResponse(sseRes.status, body, "pi-web events stream failed");
      }

      let resolveConnected!: () => void;
      const connected = new Promise<void>((resolve) => {
        resolveConnected = resolve;
      });
      let resolveStreamDone!: () => void;
      const streamDone = new Promise<void>((resolve) => {
        resolveStreamDone = resolve;
      });
      let connectedSeen = false;

      const dispatchBlock = async (block: string): Promise<void> => {
        const dataLines: string[] = [];
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
        }
        if (dataLines.length === 0) return;
        const raw = dataLines.join("\n");
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          return;
        }
        if (!isRecord(parsed)) return;
        if (parsed.type === "connected" && !connectedSeen) {
          connectedSeen = true;
          resolveConnected();
        }
        await handleEvent(parsed);
      };

      readerTask = (async () => {
        const reader = sseRes.body?.getReader();
        if (!reader) {
          error ??= "pi-web events stream has no body";
          failed = true;
          finishTerminal("error");
          return;
        }
        const decoder = new TextDecoder();
        let buffer = "";
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let index = buffer.indexOf("\n\n");
            while (index >= 0) {
              const block = buffer.slice(0, index);
              buffer = buffer.slice(index + 2);
              await dispatchBlock(block);
              if (terminalResolved || needsHuman) {
                // Stop processing after a terminal state; cancel the reader below.
                index = buffer.indexOf("\n\n");
                if (terminalResolved) break;
              }
              index = buffer.indexOf("\n\n");
            }
            if (terminalResolved) break;
          }
          if (!terminalResolved) {
            if (cancelled || input.signal?.aborted) finishTerminal("cancelled");
            else if (promptDone && finalText) finishTerminal("settled");
            else {
              error ??= "pi-web event stream closed before the prompt settled";
              failed = true;
              finishTerminal("error");
            }
          }
        } catch (readError) {
          if (!streamController.signal.aborted && !cancelled && !terminalResolved) {
            error ??= `pi-web events stream failed: ${readError instanceof Error ? readError.message : String(readError)}`;
            failed = true;
            finishTerminal("error");
          } else if (!terminalResolved) {
            finishTerminal(cancelled ? "cancelled" : "error");
          }
        } finally {
          try {
            await reader.cancel();
          } catch {
            // ignore
          }
          resolveStreamDone();
        }
      })();

      await Promise.race([connected, delay(1500), streamDone]);
      if (!terminalResolved) {
        const promptResult = await this.sendJson(
          `/api/agent/${encodeURIComponent(sessionId)}`,
          { type: "prompt", message: input.prompt },
          input.signal,
        );
        if (isRecord(promptResult) && promptResult.success === false) {
          throw errorFromResponse(200, promptResult, "pi-web rejected the prompt");
        }
      }
      await terminal;
    } catch (caught) {
      if (cancelled || input.signal?.aborted || (caught instanceof Error && caught.name === "AbortError")) {
        cancelled = true;
      } else if (!terminalResolved) {
        failed = true;
        error ??= caught instanceof Error ? caught.message : String(caught);
        if (caught instanceof ConnectorError && caught.code) {
          await emit({ type: "run.error", message: error, code: caught.code });
        } else {
          await emit({ type: "run.error", message: error });
        }
        finishTerminal("error");
      }
    } finally {
      if (overallTimer) clearTimeout(overallTimer);
      if (graceTimer) clearTimeout(graceTimer);
      input.signal?.removeEventListener("abort", onExternalAbort);
      streamController.abort();
      await readerTask?.catch(() => undefined);
      if (abortInFlight) await abortInFlight.catch(() => undefined);
    }

    let outcome: ConnectorRunResult["outcome"];
    if (cancelled || input.signal?.aborted) outcome = "cancelled";
    else if (needsHuman) outcome = "needs-human";
    else if (timedOut || failed || error) outcome = "failed";
    else outcome = "succeeded";
    if (outcome === "cancelled" && !error) error = "cancelled";
    await emit({
      type: "run.completed",
      outcome,
      ...(finalText ? { summary: finalText.slice(0, 200) } : {}),
    });
    return {
      outcome,
      finalText,
      ...(sessionId ? { sessionId } : {}),
      ...(error ? { error } : {}),
    };
  }
}

export { trimBaseUrl };
export { PiWebConnector as default };
