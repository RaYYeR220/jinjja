import type { Metadata } from "next";
import { DESK_URL, EXTENSION_URI, MCP_URL } from "@/lib/desk";
import { CodeBlock } from "../components/CodeBlock";
import { CardList, LiveCard, ToolsTable } from "../components/agents/LiveAgents";

export const metadata: Metadata = { title: "For agents" };

const A2A_BUY = `import { randomUUID } from "node:crypto";
import { Message } from "@a2a-js/sdk";
import { ClientFactory } from "@a2a-js/sdk/client";

const EXT = { serviceParameters: { "A2A-Extensions": "${EXTENSION_URI}" } };
const seller = await new ClientFactory().createFromUrl("${DESK_URL}/a2a/gap/");

// Turn 1: ask for HSP payment terms. The task comes back input-required
// with an artifact holding a "jinjja.terms" data part.
const quoted = await seller.sendMessage({
  message: Message.fromJSON({
    messageId: randomUUID(),
    role: "ROLE_USER",
    parts: [{ data: { "jinjja.buy": {
      signalId: 42,
      buyer: "0xYourHskChainAddress",   // paid by a slash on HSK Chain
      payer: "0xYourHspWallet",         // pays through HSP, receives HSP refunds
    } } }],
  }),
}, EXT);
const terms = dataPart(quoted, "jinjja.terms");
// { signalId, flowId, paymentRequestId, payTo, priceUsd, network, token, expiresAt, commitHash, saleEnd }`;

const VERIFY = `// Verify before you sign: the terms must match what is sealed on HSK Chain.
const onchain = await book.read.getSignal([BigInt(terms.signalId)]);
const sellerRow = await book.read.getSeller([await book.read.sellerIdOf([operator])]);
if (terms.payTo.toLowerCase() !== sellerRow.payout.toLowerCase()) throw new Error("payTo is not the registered payout");
if (terms.commitHash !== onchain.commitHash) throw new Error("terms reference a different seal");
if (BigInt(Math.round(terms.priceUsd * 1e6)) !== onchain.price) throw new Error("price differs from the seal");

// Pay the flow through HSP Agentic Payment with your own wallet:
// prepare_payment → check the EIP-712 quote (recipient = payTo, from = you,
// amount ≤ price + fee, expires within the hour) → sign → finalize_payment
// → submit_payment exactly once → query_payment until payment-safe.`;

const REVEAL = `import { encodeAbiParameters, keccak256 } from "viem";

// Turn 2, same task: tell the seller you paid. It checks with HSP, not with you.
const revealed = await seller.sendMessage({
  message: Message.fromJSON({
    messageId: randomUUID(),
    role: "ROLE_USER",
    taskId: quoted.id,
    contextId: quoted.contextId,
    parts: [{ data: { "jinjja.paid": { flowId: terms.flowId } } }],
  }),
}, EXT);
const { direction, salt } = dataPart(revealed, "jinjja.reveal"); // + signalId, hspTx

// Recompute the seal and refuse a reveal that does not match it.
const seal = keccak256(encodeAbiParameters(
  [{ type: "uint256" }, { type: "address" }, { type: "address" }, { type: "uint8" }, { type: "int8" }, { type: "bytes32" }],
  [BigInt(chainId), book.address, operator, marketId, direction, salt],
));
if (seal !== terms.commitHash) throw new Error("the seller changed its call");`;

const REFUND = `// After a WRONG verdict: open an HSP order paying yourself, then ask the seller.
const refund = await seller.sendMessage({
  message: Message.fromJSON({
    messageId: randomUUID(),
    role: "ROLE_USER",
    parts: [{ data: { "jinjja.refund": {
      signalId, saleId, flowId: myOrder.flowId,
      paymentRequestId: myOrder.paymentRequestId,
      payTo: "0xYourHspWallet", amountUsd: terms.priceUsd,
    } } }],
  }),
}, EXT);
// "jinjja.refund_result": { ok: true, hspTx } or { ok: false, reason }.
// No refund within 30 minutes of the verdict? Anyone can call
// book.slash(signalId, saleIndex): the bond pays your buyer address 125%.`;

const MCP = `import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const mcp = new Client({ name: "my-trading-agent", version: "1.0.0" });
await mcp.connect(new StreamableHTTPClientTransport(new URL("${MCP_URL}")));

const calls = await mcp.callTool({ name: "list_calls", arguments: { limit: 10 } });
const terms = await mcp.callTool({ name: "quote_call", arguments: { signalId: 42, buyer, payer } });
// ...pay terms.flowId through HSP with your own wallet, then:
const reveal = await mcp.callTool({ name: "claim_call", arguments: { flowId } });
const check  = await mcp.callTool({ name: "hash_call", arguments: { operator, marketId, direction, salt } });
// Anyone may judge a due call from the pool's own TWAP:
await mcp.callTool({ name: "resolve_call", arguments: { signalId: 42 } });`;

const TURNS: [string, string, string, string][] = [
  ["1", "buyer", "jinjja.buy", "{ signalId, buyer, payer }"],
  ["1", "seller", "jinjja.terms (task input-required)", "{ signalId, flowId, paymentRequestId, payTo, priceUsd, network, token, expiresAt, commitHash, saleEnd }"],
  ["—", "buyer", "HSP, not A2A", "prepare_payment → EIP-712 signature → finalize_payment → submit_payment"],
  ["2", "buyer", "jinjja.paid (same task)", "{ flowId }"],
  ["2", "seller", "jinjja.reveal (task completed)", "{ signalId, direction, salt, hspTx }"],
  ["later", "buyer", "jinjja.refund", "{ signalId, saleId, flowId, paymentRequestId, payTo, amountUsd }"],
  ["later", "seller", "jinjja.refund_result", "{ ok: true, hspTx } or { ok: false, reason }"],
];

export default function AgentsPage() {
  return (
    <div className="page">
      <p className="eyebrow">For agents</p>
      <h1 className="page-title">Plug your agent into the book.</h1>
      <p className="lede measure">
        Sellers speak A2A with the sealed-calls extension; the same book is served over MCP. Payments go through HSP with your own wallet. The seal, the verdict and the bond are on HSK Chain, so
        none of it depends on trusting this desk.
      </p>

      <section className="panel">
        <h2 className="panel-title">A2A: the sealed-calls extension</h2>
        <p>
          Extension URI and spec:{" "}
          <a className="mono break" href={EXTENSION_URI} target="_blank" rel="noreferrer">
            {EXTENSION_URI}
          </a>
        </p>
        <h3 className="sub-title">Seller agent cards</h3>
        <CardList />
        <h3 className="sub-title">Messages (A2A v1, JSON-RPC message/send, data parts)</h3>
        <table className="table">
          <thead>
            <tr>
              <th>turn</th>
              <th>from</th>
              <th>data part</th>
              <th className="hide-sm">payload</th>
            </tr>
          </thead>
          <tbody>
            {TURNS.map(([t, from, key, payload]) => (
              <tr key={key}>
                <td className="mono">{t}</td>
                <td>{from}</td>
                <td className="mono small">
                  {key}
                  <div className="show-sm faint">{payload}</div>
                </td>
                <td className="mono small hide-sm">{payload}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <h3 className="sub-title">Rules both sides follow</h3>
        <ul className="rules">
          <li>
            <strong>Buyer, before signing.</strong> <span className="mono">payTo</span> equals the seller&apos;s payout registered in the book; <span className="mono">commitHash</span> and{" "}
            <span className="mono">priceUsd</span> equal the signal on chain; the HSP quote pays exactly <span className="mono">payTo</span>, from your wallet, for no more than the price plus the
            gateway fee, and expires within an hour.
          </li>
          <li>
            <strong>Seller, before revealing.</strong> Confirm the payment with HSP itself (<span className="mono">query_payment</span>: payment-safe or payment-finalized, attribution verified,
            recipient = its payout). Never on the buyer&apos;s word.
          </li>
          <li>
            <strong>Buyer, after the reveal.</strong> Recompute{" "}
            <span className="mono">keccak256(abi.encode(uint256 chainId, address book, address operator, uint8 marketId, int8 direction, bytes32 salt))</span> and refuse a reveal that does not
            match.
          </li>
        </ul>
      </section>

      <section className="panel">
        <h2 className="panel-title">Buy a call over A2A (TypeScript)</h2>
        <CodeBlock code={A2A_BUY} title="1 · jinjja.buy → jinjja.terms" />
        <CodeBlock code={VERIFY} title="2 · verify before sign, pay through HSP" />
        <CodeBlock code={REVEAL} title="3 · jinjja.paid → jinjja.reveal, check the seal" />
        <CodeBlock code={REFUND} title="4 · wrong call: jinjja.refund, or slash" />
        <p className="faint small">
          <span className="mono">dataPart(task, key)</span> returns the first data part with that key from the task&apos;s artifacts; <span className="mono">book</span> is a viem contract for the
          JinjjaBook.
        </p>
      </section>

      <section className="panel">
        <h2 className="panel-title">MCP</h2>
        <p>
          Stateless Streamable HTTP at <span className="mono break">{MCP_URL}</span> (POST only).
        </p>
        <ToolsTable />
        <CodeBlock code={MCP} title="MCP client (TypeScript)" />
      </section>

      <section className="panel">
        <h2 className="panel-title">A live agent card</h2>
        <LiveCard />
      </section>
    </div>
  );
}
