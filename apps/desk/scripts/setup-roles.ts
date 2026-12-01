/**
 * One-time (idempotent) setup after deploying the contracts: fund each agent wallet with gas and
 * USDT from the deployer, register the four sellers with their bonds, and let the owner key accept
 * ownership of the book and the desk vault (two-step transfer).
 *
 *   DEPLOYER_KEY=… ATTESTOR_KEY=… KEEPER_KEY=… TRADER_KEY=… SELLER_*_KEY=… PUBLIC_URL=… \
 *     npx tsx scripts/setup-roles.ts [deployments/177.json]
 * env: BOND_USD (0.5), VAULT_USD (1.0), HSK_KEEPER (4), HSK_TRADER (1.5), HSK_SELLER (1.2)
 */
import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, http, parseAbi, parseEther, formatEther, formatUnits, type Address, type Hex, defineChain } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { BookClient } from "../src/lib/book.ts";

const depFile = process.argv[2] ?? new URL("../../../contracts/deployments/177.json", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const dep = JSON.parse(readFileSync(depFile, "utf8")) as { book: Address; vault: Address; factory?: Address };
const rpc = process.env.RPC_URL ?? "https://mainnet.hsk.xyz";
const chain = defineChain({ id: 177, name: "HashKey Chain", nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } });
const pub = createPublicClient({ chain, transport: http(rpc, { retryCount: 3 }) });
const key = (k: string) => privateKeyToAccount(process.env[k] as Hex);
const deployer = key("DEPLOYER_KEY");
const keeper = key("KEEPER_KEY");
const trader = key("TRADER_KEY");
const sellers: Record<string, PrivateKeyAccount> = { gap: key("SELLER_GAP_KEY"), drift: key("SELLER_DRIFT_KEY"), fade: key("SELLER_FADE_KEY"), loud: key("SELLER_LOUD_KEY") };
const USDT: Address = "0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029";
const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function transfer(address,uint256) returns (bool)"]);
const ownable = parseAbi(["function owner() view returns (address)", "function pendingOwner() view returns (address)", "function acceptOwnership()"]);
const num = (k: string, d: number) => Number(process.env[k] ?? d);

const wallet = (a: PrivateKeyAccount) => createWalletClient({ account: a, chain, transport: http(rpc) });
async function send(a: PrivateKeyAccount, req: Parameters<ReturnType<typeof wallet>["writeContract"]>[0] | { to: Address; value: bigint }) {
  const w = wallet(a);
  const hash = "to" in req ? await w.sendTransaction({ to: req.to, value: req.value, chain }) : await w.writeContract(req as never);
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`reverted ${hash}`);
  return hash;
}

async function topUpHsk(to: Address, target: bigint, label: string) {
  const bal = await pub.getBalance({ address: to });
  if (bal >= target) return console.log(`  ${label}: ${formatEther(bal)} HSK ok`);
  const h = await send(deployer, { to, value: target - bal });
  console.log(`  ${label}: +${formatEther(target - bal)} HSK ${h}`);
}
async function topUpUsdt(to: Address, target: bigint, label: string) {
  const bal = await pub.readContract({ address: USDT, abi: erc20, functionName: "balanceOf", args: [to] });
  if (bal >= target) return console.log(`  ${label}: ${formatUnits(bal, 6)} USDT ok`);
  const h = await send(deployer, { address: USDT, abi: erc20, functionName: "transfer", args: [to, target - bal], chain } as never);
  console.log(`  ${label}: +${formatUnits(target - bal, 6)} USDT ${h}`);
}

async function main() {
  console.log(`book ${dep.book} · vault ${dep.vault}`);
  console.log(`deployer ${deployer.address}: ${formatEther(await pub.getBalance({ address: deployer.address }))} HSK, ${formatUnits(await pub.readContract({ address: USDT, abi: erc20, functionName: "balanceOf", args: [deployer.address] }), 6)} USDT`);

  console.log("gas");
  await topUpHsk(keeper.address, parseEther(String(num("HSK_KEEPER", 4))), "keeper");
  await topUpHsk(trader.address, parseEther(String(num("HSK_TRADER", 1.5))), "trader");
  for (const [k, a] of Object.entries(sellers)) await topUpHsk(a.address, parseEther(String(num("HSK_SELLER", 1.2))), `seller ${k}`);

  console.log("usdt");
  const bond = BigInt(Math.round(num("BOND_USD", 0.5) * 1e6));
  for (const [k, a] of Object.entries(sellers)) await topUpUsdt(a.address, bond, `seller ${k}`);
  await topUpUsdt(dep.vault, BigInt(Math.round(num("VAULT_USD", 1) * 1e6)), "vault");

  console.log("ownership");
  for (const [name, addr] of [["book", dep.book], ["vault", dep.vault]] as const) {
    const [owner, pending] = await Promise.all([
      pub.readContract({ address: addr, abi: ownable, functionName: "owner" }),
      pub.readContract({ address: addr, abi: ownable, functionName: "pendingOwner" }).catch(() => "0x0000000000000000000000000000000000000000" as Address),
    ]);
    if (pending.toLowerCase() === keeper.address.toLowerCase()) {
      console.log(`  ${name}: accept ${await send(keeper, { address: addr, abi: ownable, functionName: "acceptOwnership", chain } as never)}`);
    } else console.log(`  ${name}: owner ${owner}`);
  }

  console.log("sellers");
  const publicUrl = process.env.PUBLIC_URL ?? "https://34-64-236-174.sslip.io";
  const ctx = { cfg: { deployment: { book: dep.book, chainId: 177 } }, pub, wallet } as never;
  const book = new BookClient(ctx);
  for (const [k, a] of Object.entries(sellers)) {
    await book.ensureSeller(a, `${publicUrl}/agents/${k}.json`, bond);
    console.log(`  ${k}: free bond ${formatUnits(await book.freeBond(a.address), 6)} USDT`);
  }
  console.log(`deployer left: ${formatEther(await pub.getBalance({ address: deployer.address }))} HSK`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
