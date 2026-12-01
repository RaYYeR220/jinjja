import { MCP_URL } from "./desk";

/** One stateless JSON-RPC call to the desk's Streamable HTTP MCP endpoint (answers as SSE or JSON). */
export async function mcpRequest<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const res = await fetch(MCP_URL, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  const text = await res.text();
  const payload = text.trim().startsWith("{")
    ? text
    : text
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trim())
        .join("");
  const msg = JSON.parse(payload) as { result?: T; error?: { message: string } };
  if (msg.error) throw new Error(msg.error.message);
  return msg.result as T;
}

export interface McpTool {
  name: string;
  description?: string;
  inputSchema?: { properties?: Record<string, { type?: string; enum?: unknown[] }>; required?: string[] };
}

export async function mcpTools(): Promise<McpTool[]> {
  return (await mcpRequest<{ tools: McpTool[] }>("tools/list")).tools;
}

/** Call a tool whose text content is JSON. */
export async function mcpCallJson<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const r = await mcpRequest<{ content: { type: string; text: string }[]; isError?: boolean }>("tools/call", { name, arguments: args });
  const t = r.content.find((c) => c.type === "text")?.text ?? "null";
  if (r.isError) throw new Error(t);
  return JSON.parse(t) as T;
}
