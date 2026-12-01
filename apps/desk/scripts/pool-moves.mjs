import { createPublicClient, http, parseAbi } from "viem";
const rpc = process.argv[2] ?? "https://mainnet02.hashkeychain.net";
const c = createPublicClient({ transport: http(rpc) });
const abi = parseAbi(["function observe(uint32[]) view returns (int56[], uint160[])","function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)"]);
const pools = { HSK: "0x4ff515761864e7838b0adb8b5b2b8b7a068905dc", ETH: "0xb92b79ed6b370d5cfee2e14b1d0983c258304c16", BTC: "0xd9ea2ce468957ba49ccc38c4758ed6ecd561449a" };
const W = 300;
for (const [sym, pool] of Object.entries(pools)) {
  // find the oldest reachable secondsAgo by binary search
  let lo = 0, hi = 7 * 86400;
  while (hi - lo > 600) { const mid = Math.floor((lo + hi) / 2); try { await c.readContract({ address: pool, abi, functionName: "observe", args: [[mid]] }); lo = mid; } catch { hi = mid; } }
  const span = lo - W;
  const step = 300;
  const agos = []; for (let a = 0; a <= span; a += step) agos.push(a);
  const pts = [...new Set(agos.flatMap((a) => [a, a + W]))].sort((x, y) => x - y);
  const [cum] = await c.readContract({ address: pool, abi, functionName: "observe", args: [pts] });
  const m = new Map(pts.map((p, i) => [p, BigInt(cum[i])]));
  const twap = agos.map((a) => Number((m.get(a) - m.get(a + W)) / BigInt(W))); // index 0 = now
  const res = { sym, coverageH: (span / 3600).toFixed(1) };
  for (const hMin of [30, 60, 120, 240]) {
    const k = (hMin * 60) / step; const moves = [];
    for (let i = 0; i + k < twap.length; i++) moves.push(twap[i] - twap[i + k]);
    const abs = moves.map(Math.abs).sort((a, b) => a - b);
    const q = (p) => abs[Math.floor(p * (abs.length - 1))];
    const ge = (t) => (moves.filter((x) => Math.abs(x) >= t).length / moves.length * 100).toFixed(0) + "%";
    res[`${hMin}m`] = { n: moves.length, p50: q(0.5), p75: q(0.75), p90: q(0.9), max: abs[abs.length - 1], "≥1": ge(1), "≥5": ge(5), "≥10": ge(10), "≥20": ge(20) };
  }
  console.log(JSON.stringify(res));
}
