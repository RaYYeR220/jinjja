/**
 * Local stand-in for the HSP Agentic Payment MCP server, built from the public setup guide:
 * the same eight tools, the same prepare → sign → finalize → submit → query sequence and status
 * names. It verifies the payer's EIP-3009 signature and walks the status machine; with `relay`
 * it also broadcasts `transferWithAuthorization` to a local chain. Used for tests and for
 * development before an egress IP is allowlisted. It is never presented as HSP itself.
 */
import { createServer, type Server } from "node:http";
import { randomUUID, createHash } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { parseSignature, verifyTypedData, keccak256, toHex, type Address, type Hex } from "viem";
import { z } from "zod";

export interface EmulatorToken {
  network: string;
  chainId: number;
  symbol: string;
  address: Address;
  decimals: number;
  name: string;
  version: string;
}

export interface EmulatorOptions {
  token: EmulatorToken;
  /** Network fee added on top of the order total, in raw token units. */
  feeRaw?: bigint;
  /** Optional on-chain relay (local chain): receives the signed authorization, returns a tx hash. */
  relay?: (auth: {
    from: Address;
    to: Address;
    value: bigint;
    validAfter: bigint;
    validBefore: bigint;
    nonce: Hex;
    v: number;
    r: Hex;
    s: Hex;
  }) => Promise<Hex>;
  /** Milliseconds between status transitions after submission. */
  stepMs?: number;
}

interface Order {
  flowId: string;
  paymentRequestId: string;
  merchantName: string;
  payTo: Address;
  amountUsd: string;
  contents: Record<string, unknown>;
  quote?: { payer: Address; raw: bigint; message: Record<string, unknown>; expiresAt: number };
  signature?: Hex;
  submittedAt?: number;
  txHash?: Hex;
  failed?: string;
}

const STATUS_PATH = ["payment-submitted", "payment-verified", "payment-processing", "payment-included", "payment-safe", "payment-finalized"];
const text = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v) }] });
const fail = (msg: string) => ({ content: [{ type: "text" as const, text: JSON.stringify({ error: msg }) }], isError: true });
const toRaw = (usd: string, decimals: number) => {
  const [i, f = ""] = usd.split(".");
  return BigInt(i!) * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0");
};

const EIP3009_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

export function createHspEmulator(o: EmulatorOptions) {
  const orders = new Map<string, Order>();
  const byRequest = new Map<string, Order>();
  const fee = o.feeRaw ?? 200n;
  const stepMs = o.stepMs ?? 400;

  const find = (flowId?: string, prId?: string) => (flowId ? orders.get(flowId) : prId ? byRequest.get(prId) : undefined);

  function statusOf(ord: Order): string {
    if (ord.failed) return "payment-failed";
    if (!ord.submittedAt) return ord.quote ? "payment-required" : "payment-required";
    const idx = Math.min(STATUS_PATH.length - 1, Math.floor((Date.now() - ord.submittedAt) / stepMs));
    const s = STATUS_PATH[idx]!;
    // A broadcast only exists from "included" on.
    if (STATUS_PATH.indexOf(s) >= 3 && !ord.txHash) return "payment-processing";
    return s;
  }

  function build() {
    const s = new McpServer({ name: "hsp-agentic-payment-emulator", version: "0.1.0" });

    s.registerTool("get_chain_config", { description: "Supported networks and tokens", inputSchema: {} }, async () =>
      text({
        networks: [{ chain_id: o.token.chainId, name: o.token.network, display_name: o.token.network, is_testnet: true }],
        tokens: [
          {
            address: o.token.address,
            chain_id: o.token.chainId,
            decimals: o.token.decimals,
            name: o.token.name,
            payment_protocol: "eip3009",
            symbol: o.token.symbol,
            version: o.token.version,
          },
        ],
      }),
    );

    s.registerTool(
      "create_order",
      { description: "Create an order from a cart mandate", inputSchema: { merchant_name: z.string(), pay_to: z.string(), cart_mandate: z.any() } },
      async ({ merchant_name, pay_to, cart_mandate }) => {
        const c = ((cart_mandate as { contents?: unknown })?.contents ?? cart_mandate) as Record<string, any>;
        const pr = c?.payment_request;
        const md = pr?.method_data?.[0];
        if (c?.merchant_authorization) return fail("do not provide merchant_authorization");
        if (!c?.id || !c?.cart_expiry || !pr?.details) return fail("cart_mandate.contents needs id, cart_expiry, payment_request.details");
        if (md?.supported_methods !== "https://www.x402.org/" || md?.data?.x402Version !== 2) return fail("method_data must be x402 v2");
        if (pr.details.total?.amount?.currency !== "USD") return fail("amount.currency must be USD");
        if (!/^0x[0-9a-fA-F]{40}$/.test(pay_to)) return fail("pay_to must be an EVM address");
        if (Date.parse(c.cart_expiry) <= Date.now()) return fail("cart already expired");
        const ord: Order = {
          flowId: randomUUID(),
          paymentRequestId: String(pr.details.id ?? `PR-${randomUUID()}`),
          merchantName: merchant_name,
          payTo: pay_to as Address,
          amountUsd: String(pr.details.total.amount.value),
          contents: c,
        };
        orders.set(ord.flowId, ord);
        byRequest.set(ord.paymentRequestId, ord);
        return text({ flow_id: ord.flowId, payment_request_id: ord.paymentRequestId, payment_url: `emulator://orders/${ord.flowId}` });
      },
    );

    s.registerTool("get_order", { description: "Read an order", inputSchema: { flow_id: z.string() } }, async ({ flow_id }) => {
      const ord = orders.get(flow_id);
      if (!ord) return fail("10003 payment not found");
      return text({
        flow_id,
        payment_request_id: ord.paymentRequestId,
        merchant_name: ord.merchantName,
        pay_to: ord.payTo,
        amount: { currency: "USD", value: ord.amountUsd },
        network: o.token.network,
        chain_id: o.token.chainId,
        gas_fee_advanced: false,
        status: statusOf(ord),
      });
    });

    s.registerTool("estimate_fee", { description: "Estimate the network fee", inputSchema: { flow_id: z.string().optional() } }, async () =>
      text({ gas_fee_raw: fee.toString(), gas_fee_advanced: false }),
    );

    s.registerTool(
      "prepare_payment",
      { description: "Lock a 5-minute quote and return EIP-712 data", inputSchema: { flow_id: z.string(), payer: z.string(), protocol: z.enum(["eip3009", "permit2"]) } },
      async ({ flow_id, payer, protocol }) => {
        const ord = orders.get(flow_id);
        if (!ord) return fail("10003 payment not found");
        if (protocol !== "eip3009") return fail("emulator supports eip3009 only");
        if (ord.submittedAt) return fail("payment already submitted");
        const raw = toRaw(ord.amountUsd, o.token.decimals) + fee;
        const now = Math.floor(Date.now() / 1000);
        const message = {
          from: payer,
          to: ord.payTo,
          value: raw.toString(),
          validAfter: "0",
          validBefore: String(now + 600),
          nonce: keccak256(toHex(`${flow_id}:${randomUUID()}`)),
        };
        const expiresAt = Date.now() + 5 * 60_000;
        ord.quote = { payer: payer as Address, raw, message, expiresAt };
        const contents = { payment_request_id: ord.paymentRequestId, payer, pay_to: ord.payTo, token: o.token.address, value: raw.toString() };
        const cartHash = createHash("sha256").update(JSON.stringify(ord.contents)).digest("hex");
        return text({
          // Same shape as the live gateway: chainId as a hex string, integers as decimal strings.
          eip712: {
            domain: { name: o.token.name, version: o.token.version, chainId: `0x${o.token.chainId.toString(16)}`, verifyingContract: o.token.address },
            types: {
              EIP712Domain: [
                { name: "name", type: "string" },
                { name: "version", type: "string" },
                { name: "chainId", type: "uint256" },
                { name: "verifyingContract", type: "address" },
              ],
              ...EIP3009_TYPES,
            },
            primaryType: "TransferWithAuthorization",
            message,
          },
          cart_hash: cartHash,
          token_total_raw: raw.toString(),
          quote_expires_at: new Date(expiresAt).toISOString(),
          pay_to: ord.payTo,
          payer,
          payment_request_id: ord.paymentRequestId,
          payment_payload: { x402Version: 2, flow_id, payload: { signature: "", authorization: message } },
          payment_mandate_contents: contents,
          gas_fee_advanced: false,
        });
      },
    );

    s.registerTool(
      "finalize_payment",
      { description: "Insert the signature and build the payment mandate", inputSchema: { signature: z.string(), payment_payload: z.any(), payment_mandate_contents: z.any(), cart_hash: z.string() } },
      async ({ signature, payment_payload }) => {
        const flowId = (payment_payload as { flow_id?: string })?.flow_id;
        const ord = flowId ? orders.get(flowId) : undefined;
        if (!ord?.quote) return fail("prepare_payment first");
        if (Date.now() > ord.quote.expiresAt) return fail("30043 quote expired");
        if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) return fail("signature must be 65 bytes");
        const ok = await verifyTypedData({
          address: ord.quote.payer,
          domain: { name: o.token.name, version: o.token.version, chainId: o.token.chainId, verifyingContract: o.token.address },
          types: EIP3009_TYPES,
          primaryType: "TransferWithAuthorization",
          message: {
            from: ord.quote.message.from as Address,
            to: ord.quote.message.to as Address,
            value: BigInt(String(ord.quote.message.value)),
            validAfter: BigInt(String(ord.quote.message.validAfter)),
            validBefore: BigInt(String(ord.quote.message.validBefore)),
            nonce: ord.quote.message.nonce as Hex,
          },
          signature: signature as Hex,
        });
        if (!ok) return fail("30008 invalid payment: signature does not match payer");
        ord.signature = signature as Hex;
        return text({ payment_mandate_json: JSON.stringify({ flow_id: ord.flowId, payment_request_id: ord.paymentRequestId, signature, payment_hash: keccak256(signature as Hex) }) });
      },
    );

    s.registerTool("submit_payment", { description: "Submit the payment mandate", inputSchema: { payment_mandate_json: z.any() } }, async ({ payment_mandate_json }) => {
      let m: { flow_id?: string };
      try {
        m = typeof payment_mandate_json === "string" ? JSON.parse(payment_mandate_json) : payment_mandate_json;
      } catch {
        return fail("payment_mandate_json is not valid JSON");
      }
      const ord = m.flow_id ? orders.get(m.flow_id) : undefined;
      if (!ord?.signature || !ord.quote) return fail("finalize_payment first");
      if (ord.submittedAt) return text({ status: statusOf(ord), flow_id: ord.flowId });
      ord.submittedAt = Date.now();
      if (o.relay) {
        const sig = parseSignature(ord.signature);
        const q = ord.quote.message;
        o.relay({
          from: q.from as Address,
          to: q.to as Address,
          value: BigInt(String(q.value)),
          validAfter: BigInt(String(q.validAfter)),
          validBefore: BigInt(String(q.validBefore)),
          nonce: q.nonce as Hex,
          v: Number(sig.v ?? 27n),
          r: sig.r,
          s: sig.s,
        }).then(
          (h) => (ord.txHash = h),
          (e) => (ord.failed = String((e as Error).message).slice(0, 200)),
        );
      } else {
        ord.txHash = keccak256(toHex(`emulated:${ord.flowId}`));
      }
      return text({ status: "payment-submitted", flow_id: ord.flowId });
    });

    s.registerTool(
      "query_payment",
      { description: "Payment status", inputSchema: { flow_id: z.string().optional(), payment_request_id: z.string().optional(), expected_merchant_name: z.string() } },
      async ({ flow_id, payment_request_id, expected_merchant_name }) => {
        const ord = find(flow_id, payment_request_id);
        if (!ord) return fail("10003 payment not found");
        const status = statusOf(ord);
        return text({
          attribution_verified: expected_merchant_name === ord.merchantName,
          payment: {
            status,
            status_reason: ord.failed,
            network: o.token.network,
            to_pay_address: ord.payTo,
            payer_address: ord.quote?.payer,
            tx_signature: STATUS_PATH.indexOf(status) >= 3 ? ord.txHash : "",
            flow_id: ord.flowId,
            payment_request_id: ord.paymentRequestId,
          },
        });
      },
    );
    return s;
  }

  /** Serve on 127.0.0.1:port (0 = random). Stateless: a fresh MCP server per request. */
  async function listen(port = 0): Promise<{ url: string; server: Server; close: () => Promise<void> }> {
    const server = createServer(async (req, res) => {
      if (req.url === "/health") {
        res.writeHead(200, { "content-type": "application/json" }).end('{"status":"ok"}');
        return;
      }
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined;
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      const mcp = build();
      res.on("close", () => {
        void transport.close();
        void mcp.close();
      });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    });
    await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
    const addr = server.address();
    const p = typeof addr === "object" && addr ? addr.port : port;
    return { url: `http://127.0.0.1:${p}/`, server, close: () =>
        new Promise<void>((r) => {
          server.closeAllConnections();
          server.close(() => r());
        }),
    };
  }

  return { listen, orders };
}
