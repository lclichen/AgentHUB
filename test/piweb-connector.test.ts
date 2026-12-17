import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import test from "node:test";
import { PiWebConnector } from "../src/connectors/piweb.ts";
import type { HubEvent } from "../src/connectors/types.ts";

interface FakePiWeb {
  url: string;
  close: () => Promise<void>;
  state: {
    token: string;
    apiKey: string;
    projectId: string;
    commands: Array<Record<string, unknown>>;
    authRequests: number;
    newRequests: Array<Record<string, unknown>>;
  };
}

async function startFakePiWeb(): Promise<FakePiWeb> {
  const state: FakePiWeb["state"] = {
    token: "emba_test_token",
    apiKey: "sk_test_key",
    projectId: "proj-1",
    commands: [],
    authRequests: 0,
    newRequests: [],
  };
  let stream: ServerResponse | undefined;
  let pendingPrompt: string | undefined;
  let pendingUiId: string | undefined;
  const writeEvent = (event: Record<string, unknown>): void => {
    stream?.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  let sessionCounter = 0;

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const raw = Buffer.concat(chunks).toString("utf8");
    let body: Record<string, unknown> = {};
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      body = {};
    }
    const json = (status: number, value: unknown): void => {
      const text = JSON.stringify(value);
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(text);
    };
    if (url.pathname === "/api/embed/auth" && req.method === "POST") {
      state.authRequests += 1;
      if (body.apiKey !== state.apiKey || body.projectId !== state.projectId) {
        json(401, { error: "invalid key" });
        return;
      }
      json(200, {
        token: state.token,
        expiresAt: Date.now() + 3600_000,
        user: { id: 1, username: "tester" },
        product: { id: "agenthub", name: "AgentHUB" },
        project: { id: state.projectId, name: "Test project", mode: "host" },
        allowedCommands: ["*"],
      });
      return;
    }
    const auth = req.headers.authorization ?? "";
    if (url.pathname === "/api/models" && req.method === "GET") {
      if (auth !== `Bearer ${state.token}`) {
        json(401, { error: "bad token" });
        return;
      }
      json(200, { models: [] });
      return;
    }
    if (url.pathname === "/api/agent/new" && req.method === "POST") {
      if (auth !== `Bearer ${state.token}`) {
        json(401, { error: "bad token" });
        return;
      }
      state.newRequests.push(body);
      sessionCounter += 1;
      const sessionId = `sess-${sessionCounter}`;
      json(200, { success: true, sessionId, mode: "host" });
      return;
    }
    const eventsMatch = /^\/api\/agent\/([^/]+)\/events$/.exec(url.pathname);
    if (eventsMatch && req.method === "GET") {
      stream = res;
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      res.write(`data: ${JSON.stringify({ type: "connected", sessionId: eventsMatch[1], isStreaming: false, pendingExtensionUiIds: [] })}\n\n`);
      req.on("close", () => {
        if (stream === res) stream = undefined;
      });
      return;
    }
    const agentMatch = /^\/api\/agent\/([^/]+)$/.exec(url.pathname);
    if (agentMatch && req.method === "POST") {
      if (auth !== `Bearer ${state.token}`) {
        json(401, { error: "bad token" });
        return;
      }
      state.commands.push({ sessionId: agentMatch[1], ...body });
      if (body.type === "prompt") {
        const prompt = String(body.message ?? "");
        pendingPrompt = prompt;
        setTimeout(() => {
          writeEvent({ type: "agent_start" });
          writeEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "partial " } });
          if (prompt.includes("HANG")) {
          return;
        }
        if (prompt.includes("UI")) {
            pendingUiId = "ui-1";
            writeEvent({ type: "extension_ui_request", id: pendingUiId, method: "confirm", title: "Proceed?", message: "Confirm test" });
            return;
          }
          finishPrompt(prompt);
        }, 5);
      } else if (body.type === "abort") {
        writeEvent({ type: "agent_settled", aborted: true });
      } else if (body.type === "extension_ui_response") {
        pendingUiId = undefined;
        finishPrompt(pendingPrompt ?? "");
      }
      json(200, { success: true, data: null });
      return;
    }
    json(404, { error: "not found" });
  };

  const finishPrompt = (prompt: string): void => {
    if (prompt.includes("FAIL")) {
      writeEvent({ type: "prompt_error", errorMessage: "simulated failure" });
      return;
    }
    if (prompt.includes("TOOL")) {
      writeEvent({ type: "tool_execution_start", toolName: "read", toolCallId: "call-1", args: { path: "README.md" } });
      writeEvent({ type: "tool_execution_end", toolCallId: "call-1", toolName: "read", result: { content: "ok" } });
    }
    writeEvent({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: `reply to ${prompt}` }] },
    });
    writeEvent({ type: "prompt_done" });
    writeEvent({ type: "agent_settled", aborted: false });
  };

  const server = createServer((req, res) => {
    void handler(req, res).catch((error) => {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: String(error) }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    state,
    close: async () => {
      stream?.end();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}

test("PiWebConnector tests connection and exchanges the embed token", async (t) => {
  const fake = await startFakePiWeb();
  t.after(fake.close);
  const connector = new PiWebConnector({
    id: "c1",
    kind: "pi-web",
    baseUrl: fake.url,
    apiKey: "sk_test_key",
    defaultProjectId: "proj-1",
  });
  const health = await connector.testConnection();
  assert.equal(health.ok, true, JSON.stringify(health));
  assert.equal(health.projectId, "proj-1");
  assert.ok(fake.state.authRequests >= 1);

  const bad = new PiWebConnector({
    id: "c2",
    kind: "pi-web",
    baseUrl: fake.url,
    apiKey: "sk_wrong",
    defaultProjectId: "proj-1",
  });
  const badHealth = await bad.testConnection();
  assert.equal(badHealth.ok, false);
  assert.equal(badHealth.status, 401);
});

test("PiWebConnector runs a prompt, normalizes events and returns final text", async (t) => {
  const fake = await startFakePiWeb();
  t.after(fake.close);
  const connector = new PiWebConnector({
    id: "c1",
    kind: "pi-web",
    baseUrl: fake.url,
    apiKey: "sk_test_key",
    defaultProjectId: "proj-1",
  });
  const events: HubEvent[] = [];
  let sessionId: string | undefined;
  const result = await connector.run({
    prompt: "TOOL check",
    timeoutMs: 5000,
    onSession: (id) => {
      sessionId = id;
    },
    onEvent: (event) => {
      events.push(event);
    },
  });
  assert.equal(result.outcome, "succeeded");
  assert.equal(result.finalText, "reply to TOOL check");
  assert.ok(sessionId);
  assert.equal(fake.state.newRequests[0].type, "ensure_session");
  assert.equal(fake.state.newRequests[0].projectId, "proj-1");
  assert.ok(events.some((event) => event.type === "assistant.delta" && event.text === "partial "));
  assert.ok(events.some((event) => event.type === "assistant.message" && event.text === "reply to TOOL check"));
  assert.ok(events.some((event) => event.type === "tool.call" && event.toolName === "read"));
  assert.ok(events.some((event) => event.type === "tool.result" && event.toolCallId === "call-1"));
  assert.ok(events.some((event) => event.type === "run.completed" && event.outcome === "succeeded"));
});

test("PiWebConnector denies extension UI requests by default", async (t) => {
  const fake = await startFakePiWeb();
  t.after(fake.close);
  const connector = new PiWebConnector({
    id: "c1",
    kind: "pi-web",
    baseUrl: fake.url,
    apiKey: "sk_test_key",
    defaultProjectId: "proj-1",
  });
  const events: HubEvent[] = [];
  const result = await connector.run({
    prompt: "UI confirm",
    timeoutMs: 5000,
    uiPolicy: "deny",
    onEvent: (event) => {
      events.push(event);
    },
  });
  assert.equal(result.outcome, "succeeded");
  const response = fake.state.commands.find((command) => command.type === "extension_ui_response");
  assert.ok(response);
  assert.equal(response.id, "ui-1");
  assert.equal(response.cancelled, true);
  assert.ok(events.some((event) => event.type === "ui.request" && event.action === "denied"));
});

test("PiWebConnector reports needs-human UI policy and aborts", async (t) => {
  const fake = await startFakePiWeb();
  t.after(fake.close);
  const connector = new PiWebConnector({
    id: "c1",
    kind: "pi-web",
    baseUrl: fake.url,
    apiKey: "sk_test_key",
    defaultProjectId: "proj-1",
  });
  const result = await connector.run({ prompt: "UI needs human", timeoutMs: 5000, uiPolicy: "needs-human" });
  assert.equal(result.outcome, "needs-human");
  assert.ok(fake.state.commands.some((command) => command.type === "extension_ui_response" && command.cancelled === true));
  assert.ok(fake.state.commands.some((command) => command.type === "abort"));
});

test("PiWebConnector reports prompt errors and supports cancellation", async (t) => {
  const fake = await startFakePiWeb();
  t.after(fake.close);
  const connector = new PiWebConnector({
    id: "c1",
    kind: "pi-web",
    baseUrl: fake.url,
    apiKey: "sk_test_key",
    defaultProjectId: "proj-1",
  });
  const failed = await connector.run({ prompt: "FAIL now", timeoutMs: 5000 });
  assert.equal(failed.outcome, "failed");
  assert.match(failed.error ?? "", /simulated failure/);

  const controller = new AbortController();
  setTimeout(() => controller.abort(), 30);
  const cancelled = await connector.run({ prompt: "HANG", timeoutMs: 5000, signal: controller.signal });
  assert.equal(cancelled.outcome, "cancelled");
  assert.ok(fake.state.commands.some((command) => command.type === "abort"));
});
