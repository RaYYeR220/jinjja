import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Hex } from "viem";
import {
  HSP_TOOLS,
  type HspEvent,
  type HspTool,
  type HspToken,
  type OrderRef,
  type PaymentProtocol,
  type PaymentState,
  type PreparedPayment,
} from "./types.ts";

export const HSP_QA_URL = "https://mcp-qa.hashkeymerchant.com/";

/** A gateway that answers with an HTML page (e.g. a firewall block) gets a one-line summary instead. */
export function cleanGatewayText(text: string): string {
  if (!/<(!doctype|html|head|body)\b/i.test(text)) return text;
  const status = /\b(4\d\d|5\d\d)\b/.exec(text)?.[1];
  const blocked = /attention required|you have been blocked|cloudflare/i.test(text);
  return blocked ? `the gateway's firewall blocked the request${status ? ` (HTTP ${status})` : ""}` : `the gateway answered with an HTML page${status ? ` (HTTP ${status})` : ""}`;
}

export class HspError extends Error {
  constructor(
    readonly tool: HspTool,
    message: string,
    readonly code?: string,
  ) {
    super(`HSP ${tool}: ${cleanGatewayText(message)}`);
  }
}

/** Read a field whether the gateway returns it flat or nested under payment/order/data. */
export function field<T = unknown>(o: unknown, ...names: string[]): T | undefined {
  const pick = (x: unknown) => {
    if (!x || typeof x !== "object") return undefined;
    for (const n of names) {
      const v = (x as Record<string, unknown>)[n];
      if (v !== undefined && v !== null && v !== "") return v as T;
    }
    return undefined;
  };
  const top = pick(o);
  if (top !== undefined) return top;
  if (!o || typeof o !== "object") return undefined;
  for (const k of ["payment", "order", "data", "result"]) {
    const nested = pick((o as Record<string, unknown>)[k]);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

/** Tool results come as structuredContent or JSON text, sometimes wrapped in `{code, msg, data}`. */
export function parseToolResult(tool: HspTool, r: { content?: unknown; structuredContent?: unknown; isError?: unknown }) {
  const text = Array.isArray(r.content)
    ? (r.content as { type?: string; text?: string }[])
        .filter((c) => c.type === "text")
        .map((c) => c.text ?? "")
        .join("\n")
    : "";
  if (r.isError) {
    const code = /\b(\d{5})\b/.exec(text)?.[1];
    throw new HspError(tool, text.slice(0, 500) || "tool error", code);
  }
  let v: unknown = r.structuredContent;
  if (v === undefined) {
    try {
      v = JSON.parse(text);
    } catch {
      v = text;
    }
  }
  if (v && typeof v === "object" && "code" in v && "data" in v) {
    const env = v as { code: unknown; msg?: string; message?: string; data: unknown };
    const ok = env.code === 0 || env.code === "0" || env.code === 200 || env.code === "200";
    if (!ok) throw new HspError(tool, `${String(env.code)} ${env.msg ?? env.message ?? ""}`.trim(), String(env.code));
    v = env.data;
  }
  return v;
}

/** Every (network, token) pair in a `get_chain_config` response, joined by chain id. */
export function tokensFromConfig(cfg: unknown): HspToken[] {
  const c = (cfg ?? {}) as { networks?: Record<string, unknown>[]; tokens?: Record<string, unknown>[] };
  const names = new Map<number, string>();
  for (const n of c.networks ?? []) names.set(Number(n.chain_id ?? n.chainId), String(n.name ?? n.network ?? ""));
  const out: HspToken[] = [];
  for (const t of c.tokens ?? []) {
    const chainId = Number(t.chain_id ?? t.chainId);
    const protocol = String(t.payment_protocol ?? t.protocol ?? "").toLowerCase();
    if (protocol !== "eip3009" && protocol !== "permit2") continue;
    out.push({
      network: String(t.network ?? names.get(chainId) ?? chainId),
      chainId,
      symbol: String(t.symbol ?? t.name ?? ""),
      address: String(t.address) as HspToken["address"],
      decimals: Number(t.decimals ?? 6),
      protocol,
      version: t.version ? String(t.version) : undefined,
      permit2Spender: t.permit2_spender ? (String(t.permit2_spender) as HspToken["address"]) : undefined,
    });
  }
  return out;
}

export interface HspClientOptions {
  url?: string;
  /** Team attribution label (`merchant_name`). Must be identical on create and query. */
  merchantName: string;
  onEvent?: (e: HspEvent) => void;
  clientName?: string;
}

/**
 * Thin client for the HSP Agentic Payment MCP server (Streamable HTTP).
 * Argument names are resolved against each tool's live input schema, falling back to the guide's names.
 */
export class HspClient {
  readonly url: string;
  readonly merchantName: string;
  private client?: Client;
  private connecting?: Promise<Client>;
  private schemas = new Map<string, Set<string>>();

  constructor(private opts: HspClientOptions) {
    this.url = opts.url ?? HSP_QA_URL;
    if (!opts.merchantName || opts.merchantName !== opts.merchantName.trim()) throw new Error("merchantName must be a non-empty, unpadded string");
    this.merchantName = opts.merchantName;
  }

  private async connect(): Promise<Client> {
    if (this.client) return this.client;
    this.connecting ??= (async () => {
      const client = new Client({ name: this.opts.clientName ?? "jinjja", version: "0.1.0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(this.url)));
      const { tools } = await client.listTools();
      for (const t of tools) {
        const props = (t.inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties ?? {};
        this.schemas.set(t.name, new Set(Object.keys(props)));
      }
      const missing = HSP_TOOLS.filter((n) => !this.schemas.has(n));
      if (missing.length) {
        await client.close().catch(() => undefined);
        throw new Error(`HSP MCP server is missing tools: ${missing.join(", ")}`);
      }
      this.client = client;
      return client;
    })().finally(() => {
      this.connecting = undefined;
    });
    return this.connecting;
  }

  async close() {
    await this.client?.close().catch(() => undefined);
    this.client = undefined;
  }

  /** Live tool list with input schemas (for discovery screens and docs). */
  async tools() {
    const c = await this.connect();
    return (await c.listTools()).tools;
  }

  /** First candidate argument name that the tool's schema declares; the first candidate otherwise. */
  private key(tool: HspTool, ...candidates: string[]) {
    const props = this.schemas.get(tool);
    return candidates.find((c) => props?.has(c)) ?? candidates[0]!;
  }

  async call(tool: HspTool, args: Record<string, unknown>): Promise<unknown> {
    const started = Date.now();
    const emit = (e: Partial<HspEvent>) =>
      this.opts.onEvent?.({ at: started, tool, ms: Date.now() - started, args, ok: false, ...e });
    for (let attempt = 0; ; attempt++) {
      try {
        const c = await this.connect();
        const r = await c.callTool({ name: tool, arguments: args });
        const v = parseToolResult(tool, r as never);
        emit({ ok: true, result: v });
        return v;
      } catch (e) {
        // Tool-level errors are final; transport errors get one reconnect.
        if (e instanceof HspError || attempt > 0) {
          emit({ ok: false, error: (e as Error).message });
          throw e;
        }
        this.client = undefined;
      }
    }
  }

  async chainConfig(): Promise<{ raw: unknown; tokens: HspToken[] }> {
    const raw = await this.call("get_chain_config", {});
    return { raw, tokens: tokensFromConfig(raw) };
  }

  async createOrder(payTo: string, cartMandate: unknown): Promise<OrderRef> {
    const r = await this.call("create_order", {
      [this.key("create_order", "merchant_name")]: this.merchantName,
      [this.key("create_order", "pay_to")]: payTo,
      [this.key("create_order", "cart_mandate")]: cartMandate,
    });
    const flowId = field<string>(r, "flow_id");
    const paymentRequestId = field<string>(r, "payment_request_id");
    if (!flowId || !paymentRequestId) throw new HspError("create_order", `no flow_id/payment_request_id in ${JSON.stringify(r).slice(0, 200)}`);
    return { flowId: String(flowId), paymentRequestId: String(paymentRequestId), paymentUrl: field<string>(r, "payment_url") };
  }

  getOrder(flowId: string) {
    return this.call("get_order", { [this.key("get_order", "flow_id")]: flowId });
  }

  estimateFee(flowId: string) {
    return this.call("estimate_fee", { [this.key("estimate_fee", "flow_id")]: flowId });
  }

  async prepare(flowId: string, payer: string, protocol: PaymentProtocol): Promise<PreparedPayment> {
    const r = await this.call("prepare_payment", {
      [this.key("prepare_payment", "flow_id")]: flowId,
      [this.key("prepare_payment", "payer", "payer_address", "from")]: payer,
      [this.key("prepare_payment", "protocol", "payment_protocol")]: protocol,
    });
    const p = {
      ...(r as Record<string, unknown>),
      eip712: field(r, "eip712"),
      cart_hash: field<string>(r, "cart_hash"),
      token_total_raw: String(field(r, "token_total_raw") ?? ""),
      payment_payload: field(r, "payment_payload"),
      payment_mandate_contents: field(r, "payment_mandate_contents"),
    } as PreparedPayment;
    if (!p.eip712 || !p.cart_hash || !p.token_total_raw) throw new HspError("prepare_payment", "incomplete quote (eip712/cart_hash/token_total_raw missing)");
    return p;
  }

  async finalize(signature: Hex, p: PreparedPayment): Promise<unknown> {
    const r = await this.call("finalize_payment", {
      [this.key("finalize_payment", "signature")]: signature,
      [this.key("finalize_payment", "payment_payload")]: p.payment_payload,
      [this.key("finalize_payment", "payment_mandate_contents")]: p.payment_mandate_contents,
      [this.key("finalize_payment", "cart_hash")]: p.cart_hash,
    });
    const json = field(r, "payment_mandate_json");
    if (json === undefined) throw new HspError("finalize_payment", "no payment_mandate_json returned");
    return json;
  }

  submit(paymentMandateJson: unknown) {
    return this.call("submit_payment", { [this.key("submit_payment", "payment_mandate_json", "payment_mandate")]: paymentMandateJson });
  }

  async query(ref: { flowId?: string; paymentRequestId?: string }): Promise<PaymentState> {
    const r = await this.call("query_payment", {
      ...(ref.flowId ? { [this.key("query_payment", "flow_id")]: ref.flowId } : {}),
      ...(ref.paymentRequestId ? { [this.key("query_payment", "payment_request_id")]: ref.paymentRequestId } : {}),
      [this.key("query_payment", "expected_merchant_name")]: this.merchantName,
    });
    const status = String(field(r, "status") ?? "unknown");
    return {
      status,
      statusReason: field<string>(r, "status_reason"),
      txHash: (field<string>(r, "tx_signature", "tx_hash") as Hex | undefined) || undefined,
      network: field<string>(r, "network"),
      payTo: field<string>(r, "to_pay_address", "pay_to"),
      payer: field<string>(r, "payer_address", "payer"),
      attributionVerified: field<boolean>(r, "attribution_verified") === true,
      raw: (r ?? {}) as Record<string, unknown>,
    };
  }
}
