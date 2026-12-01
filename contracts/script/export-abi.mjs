// Copies the ABIs of the deployable contracts from Foundry's out/ into abi/<Name>.json.
// Run after `forge build`: `pnpm abi` (or `node script/export-abi.mjs`).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const names = ["JinjjaBook", "JinjjaVault", "JinjjaVaultFactory"];

mkdirSync(join(root, "abi"), { recursive: true });
for (const name of names) {
  const artifact = JSON.parse(readFileSync(join(root, "out", `${name}.sol`, `${name}.json`), "utf8"));
  writeFileSync(join(root, "abi", `${name}.json`), `${JSON.stringify(artifact.abi, null, 2)}\n`);
  console.log(`abi/${name}.json  ${artifact.abi.length} entries`);
}
