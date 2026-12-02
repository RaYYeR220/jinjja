// Renders the numbers in README.md from results files, so nothing in the README is typed by hand.
//   node scripts/render-docs.mjs
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const readme = "README.md";
let md = readFileSync(readme, "utf8");
const block = (name, body) => {
  const re = new RegExp(`<!-- numbers:${name} -->[\\s\\S]*?<!-- /numbers:${name} -->`);
  md = md.replace(re, `<!-- numbers:${name} -->\n${body}\n<!-- /numbers:${name} -->`);
};

const replay = JSON.parse(readFileSync("apps/desk/results/replay.json", "utf8"));
const calls = replay.sellers.reduce((s, x) => s + x.calls, 0);
const right = replay.sellers.reduce((s, x) => s + x.right, 0);
const tip = replay.sellers.reduce((s, x) => s + x.buyerCostTipRoomUsd, 0);
const jj = replay.sellers.reduce((s, x) => s + x.buyerCostJinjjaUsd, 0);
block(
  "replay",
  `On ${Math.floor(replay.source.hours)} hours of real WHSK/USDT history, four sellers made **${calls} calls; ${right} were right.** A tip room charges for all ${calls}: **$${tip.toFixed(2)}**. On Jinjja you pay for the ${right}: **$${jj.toFixed(2)}**.`,
);

if (existsSync("contracts/deployments/177.json")) {
  const d = JSON.parse(readFileSync("contracts/deployments/177.json", "utf8"));
  const x = (a) => `[\`${a}\`](https://hsk.blockscout.com/address/${a})`;
  block(
    "deployment",
    [
      `- JinjjaBook: ${x(d.book)}`,
      d.factory ? `- JinjjaVaultFactory: ${x(d.factory)}` : null,
      d.vault ? `- JinjjaVault (desk): ${x(d.vault)}` : null,
      "",
      "Every sealed call, sale, verdict, refund and slash, with links: [PROOF.md](PROOF.md). Check every recorded sale and refund against its payment network yourself: `npx tsx apps/desk/scripts/verify-onchain.ts`.",
    ]
      .filter((l) => l !== null)
      .join("\n"),
  );
}
writeFileSync(readme, md);
console.log(`README: ${calls} calls, ${right} right, tip room $${tip.toFixed(2)} vs $${jj.toFixed(2)}`);
