import type { Metadata } from "next";
import { REPO_URL } from "@/lib/desk";
import { CodeBlock } from "../components/CodeBlock";
import { Addresses } from "../components/proof/Addresses";

export const metadata: Metadata = { title: "Proof" };

const VERIFY = `git clone ${REPO_URL} && cd jinjja
pnpm install
cd apps/desk
# reads contracts/deployments/177.json; or pass a deployment file
npx tsx scripts/verify-onchain.ts
# optional: RPC_URL=<HSK Chain RPC>  SEPOLIA_RPC=<payment network RPC>`;

export default function ProofPage() {
  return (
    <div className="page">
      <p className="eyebrow">Proof</p>
      <h1 className="page-title">Check it without us.</h1>
      <p className="lede measure">
        Every seal, sale, verdict, refund and slash is an event on HSK Chain. Every sale and refund carries the hash of its HSP payment. You can recheck all of it from the two chains with no desk
        involved.
      </p>

      <section className="panel">
        <h2 className="panel-title">Addresses</h2>
        <Addresses />
      </section>

      <section className="panel">
        <h2 className="panel-title">Run the independent check</h2>
        <p className="measure">
          <span className="mono">verify-onchain</span> reads every Committed, SaleRecorded, Resolved, RefundRecorded and Slashed event from the book on HSK Chain mainnet. For every sale and refund it
          then fetches the HSP transaction on the payment network and checks that it exists, succeeded, and moved at least the recorded amount of USDC.
        </p>
        <CodeBlock code={VERIFY} lang="sh" title="shell" />
      </section>

      <section className="panel">
        <h2 className="panel-title">Honest limits</h2>
        <ul className="rules">
          <li>
            <strong>The HSP leg runs on HSP&apos;s QA test network.</strong> The organisers point builders at HSP&apos;s QA environment, so buyer payments and refunds settle in test USDC on that
            network. Bonds, verdicts, slashes and vault trades are on HSK Chain mainnet.
          </li>
          <li>
            <strong>The attestor is trusted.</strong> HSP payments happen on another network, so a signer relays &ldquo;this payment happened&rdquo; to the book as an EIP-712 receipt. It signs only
            payments it confirmed with HSP itself, and every receipt carries the HSP transaction hash and the payment network&apos;s chain id, so anyone can check the transfer.
          </li>
          <li>
            <strong>Thin pools are easier to push.</strong> Calls are judged by each HSKSwap pool&apos;s own 5-minute TWAP. Moving WHSK/USDT for five minutes costs far more than a call is worth; the
            WETH/USDT and WBTC/USDT pools are much thinner, so their verdicts deserve less weight.
          </li>
          <li>
            <strong>A pool that forgets voids the call.</strong> If the pool&apos;s observation history no longer covers a call&apos;s windows when it is judged, the call is void: the bond unlocks and
            the record does not count it either way.
          </li>
        </ul>
      </section>
    </div>
  );
}
