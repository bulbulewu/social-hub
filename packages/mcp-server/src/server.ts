// MCP stdio server — Phase 9, Prompt 9.3.
//
// Minimal hand-rolled JSON-RPC 2.0 over newline-delimited stdio
// (the MCP transport): no MCP SDK dependency, so there is nothing
// to install. One JSON object per line in, one per line out.
// Protocol responses go to stdout ONLY; all logging goes to stderr
// (anything else on stdout corrupts the protocol).
//
// Supported: initialize, ping, tools/list, tools/call.
// Notifications (no `id`) get no reply. Malformed lines get a
// -32700 parse error; unknown methods get -32601.
import { describeTools, handleToolCall, type ToolContext } from "./tools.ts";

export interface McpServerContext extends ToolContext {
  /** Called for every protocol line (stderr in production). */
  onLog?: (line: string) => void;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function respond(
  send: (line: string) => void,
  id: string | number | null,
  result: unknown,
): void {
  send(JSON.stringify({ jsonrpc: "2.0", id, result }));
}

function respondError(
  send: (line: string) => void,
  id: string | number | null,
  code: number,
  message: string,
): void {
  send(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }));
}

export async function serveMcp(
  lines: AsyncIterable<string>,
  send: (line: string) => void,
  ctx: McpServerContext,
): Promise<void> {
  for await (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    let req: JsonRpcRequest;
    try {
      req = JSON.parse(line) as JsonRpcRequest;
    } catch {
      respondError(send, null, -32700, "parse error: line is not JSON");
      continue;
    }
    // Notification (no id): acknowledge silently.
    if (req.id === undefined || req.id === null) continue;
    const id = req.id;
    if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
      respondError(send, id, -32600, "invalid request");
      continue;
    }
    ctx.onLog?.(`mcp ${req.method}`);

    if (req.method === "initialize") {
      respond(send, id, {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "social-hub", version: "0.2.0" },
      });
      continue;
    }
    if (req.method === "ping") {
      respond(send, id, {});
      continue;
    }
    if (req.method === "tools/list") {
      respond(send, id, { tools: describeTools() });
      continue;
    }
    if (req.method === "tools/call") {
      const params = req.params ?? {};
      const name = typeof params.name === "string" ? params.name : "";
      const result = handleToolCall(name, params.arguments ?? {}, ctx);
      respond(send, id, {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        isError: !result.ok,
      });
      continue;
    }
    respondError(send, id, -32601, `method not found: ${req.method}`);
  }
}
