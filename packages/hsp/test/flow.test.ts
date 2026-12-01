import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Address } from "viem";
import { createHspEmulator } from "../src/emulator.ts";
import { HspClient, HspError, tokensFromConfig } from "../src/client.ts";
import { openOrder, payOrder, checkQuote, PaymentRefused, awaitSettlement } from "../src/flows.ts";
import { buildCartMandate, selectToken, usd } from "../src/cart.ts";
import type { HspToken, PreparedPayment } from "../src/types.ts";

const TOKEN = {
  network: "sepolia",
  chainId: 11155111,
  symbol: "USDC",
  address: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238" as Address,
  decimals: 6,
  name: "USDC",
  version: "2",
};

let url = "";
let close: () => Promise<void>;
beforeAll(async () => {
  const emu = createHspEmulator({ token: TOKEN, feeRaw: 200n, stepMs: 30 });
  const l = await emu.listen(0);
  url = l.url;
  close = l.close;
});
afterAll(async () => close?.());

const seller = privateKeyToAccount(generatePrivateKey());
const buyer = privateKeyToAccount(generatePrivateKey());

async function sellerOrder(amountUsd = "0.25") {
  const hsp = new HspClient({ url, merchantName: "Jinjja" });
  const { tokens } = await hsp.chainConfig();
  const token = selectToken(tokens, { network: "sepolia", symbol: "USDC" });
  const order = await openOrder(hsp, { id: `call-${Date.now()}-${Math.random()}`, payTo: seller.address, amountUsd, label: "Call #1", token });
  return { hsp, token, order };
}

describe("cart + config", () => {
  it("normalises USD amounts", () => {
    expect(usd("0.250000")).toBe("0.25");
    expect(usd(1.5)).toBe("1.5");
    expect(usd("2")).toBe("2");
    expect(() => usd("-1")).toThrow();
    expect(() => usd("1e3")).toThrow();
  });

  it("builds an x402 v2 cart without merchant_authorization", () => {
    const token = { ...TOKEN, protocol: "eip3009" } as HspToken;
    const cart = buildCartMandate({ id: "c1", amountUsd: "0.30", label: "x", expiresAt: Date.now() + 1000, token, merchantName: "Jinjja" });
    const md = cart.contents.payment_request.method_data[0]!;
    expect(md.supported_methods).toBe("https://www.x402.org/");
    expect(md.data.x402Version).toBe(2);
    expect(cart.contents.payment_request.details.total.amount).toEqual({ currency: "USD", value: "0.3" });
    expect(JSON.stringify(cart)).not.toContain("merchant_authorization");
  });

  it("parses the live chain-config shape (networks[] + tokens[])", () => {
    const tokens = tokensFromConfig({
      networks: [{ chain_id: 11155111, name: "sepolia" }, { chain_id: 133, name: "hashkey-testnet" }],
      tokens: [
        { address: TOKEN.address, chain_id: 11155111, decimals: 6, payment_protocol: "eip3009", symbol: "USDC", version: "2" },
        { address: "0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6", chain_id: 133, decimals: 6, payment_protocol: "eip3009", symbol: "USDC" },
        { address: "0x0000000000000000000000000000000000000001", chain_id: 133, decimals: 6, payment_protocol: "bogus", symbol: "X" },
      ],
    });
    expect(tokens).toHaveLength(2);
    expect(selectToken(tokens, { network: "hashkey-testnet", symbol: "USDC" }).chainId).toBe(133);
    expect(() => selectToken(tokens, { symbol: "USDC" })).toThrow(/exactly one/);
  });
});

describe("A2A payment through the gateway flow", () => {
  it("receiving agent opens an order, paying agent pays it end to end", async () => {
    const { token, order } = await sellerOrder("0.25");
    const buyerHsp = new HspClient({ url, merchantName: "Jinjja" });
    const steps: string[] = [];
    const res = await payOrder(buyerHsp, {
      flowId: order.flowId,
      paymentRequestId: order.paymentRequestId,
      account: buyer,
      expect: { payTo: seller.address, token, maxRaw: 260_000n, minRaw: 250_000n },
      approve: () => true,
      onStep: (s) => steps.push(s.kind),
      pollMs: 20,
      timeoutMs: 5_000,
    });
    expect(["payment-safe", "payment-finalized"]).toContain(res.state.status);
    expect(res.state.attributionVerified).toBe(true);
    expect(res.state.txHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(res.quote.token_total_raw).toBe("250200");
    expect(steps.slice(0, 5)).toEqual(["order", "quote", "signed", "finalized", "submitted"]);
  });

  it("refuses to sign when the quote pays someone else", async () => {
    const { token, order } = await sellerOrder("0.25");
    const buyerHsp = new HspClient({ url, merchantName: "Jinjja" });
    const impostor = privateKeyToAccount(generatePrivateKey()).address;
    await expect(
      payOrder(buyerHsp, { flowId: order.flowId, account: buyer, expect: { payTo: impostor, token, maxRaw: 1_000_000n }, pollMs: 20 }),
    ).rejects.toBeInstanceOf(PaymentRefused);
  });

  it("refuses a quote above the agreed ceiling", async () => {
    const { token, order } = await sellerOrder("0.50");
    const buyerHsp = new HspClient({ url, merchantName: "Jinjja" });
    await expect(
      payOrder(buyerHsp, { flowId: order.flowId, account: buyer, expect: { payTo: seller.address, token, maxRaw: 300_000n }, pollMs: 20 }),
    ).rejects.toThrow(/exceeds the ceiling/);
  });

  it("stops when the owner policy does not approve", async () => {
    const { token, order } = await sellerOrder("0.25");
    const buyerHsp = new HspClient({ url, merchantName: "Jinjja" });
    await expect(
      payOrder(buyerHsp, { flowId: order.flowId, account: buyer, expect: { payTo: seller.address, token, maxRaw: 1_000_000n }, approve: (st) => st !== "submit", pollMs: 20 }),
    ).rejects.toThrow(/not approved for submission/);
  });

  it("attribution is only verified for the same team name", async () => {
    const { order } = await sellerOrder("0.10");
    const other = new HspClient({ url, merchantName: "SomeoneElse" });
    const st = await awaitSettlement(other, { flowId: order.flowId }, { pollMs: 10, timeoutMs: 50 });
    expect(st.attributionVerified).toBe(false);
  });

  it("surfaces gateway errors with their code", async () => {
    const hsp = new HspClient({ url, merchantName: "Jinjja" });
    await expect(hsp.getOrder("nope")).rejects.toBeInstanceOf(HspError);
  });
});

describe("checkQuote", () => {
  const token = { ...TOKEN, protocol: "eip3009" } as HspToken;
  const base = (over: Record<string, unknown> = {}): PreparedPayment => ({
    eip712: {
      domain: { name: "USDC", version: "2", chainId: TOKEN.chainId, verifyingContract: TOKEN.address },
      types: {},
      primaryType: "TransferWithAuthorization",
      message: { from: buyer.address, to: seller.address, value: "100", validAfter: "0", validBefore: String(Math.floor(Date.now() / 1000) + 600), nonce: "0x" + "11".repeat(32), ...over },
    },
    cart_hash: "ab",
    token_total_raw: "100",
    payment_payload: {},
    payment_mandate_contents: {},
  });
  it("accepts a matching quote", () => {
    expect(() => checkQuote(base(), buyer.address, { payTo: seller.address, token, maxRaw: 100n })).not.toThrow();
  });
  it("rejects a wrong chain", () => {
    const q = base();
    q.eip712.domain.chainId = 1;
    expect(() => checkQuote(q, buyer.address, { payTo: seller.address, token, maxRaw: 100n })).toThrow(/chain/);
  });
  it("rejects a long-lived authorization", () => {
    const q = base({ validBefore: String(Math.floor(Date.now() / 1000) + 86_400) });
    expect(() => checkQuote(q, buyer.address, { payTo: seller.address, token, maxRaw: 100n })).toThrow(/more than an hour/);
  });
  it("rejects a value that differs from token_total_raw", () => {
    const q = base({ value: "99" });
    expect(() => checkQuote(q, buyer.address, { payTo: seller.address, token, maxRaw: 100n })).toThrow(/differs/);
  });
});
