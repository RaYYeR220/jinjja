import { loadConfig } from "./config.ts";
import { makeCtx } from "./context.ts";
import { STRATEGIES } from "./lib/strategies.ts";
import { SellerAgent } from "./agents/seller.ts";
import { TraderAgent } from "./agents/trader.ts";
import { Keeper } from "./keeper.ts";
import { createServer } from "./server.ts";
import { mountMcp } from "./mcp.ts";

const cfg = loadConfig();
const ctx = makeCtx(cfg);
const sellers = STRATEGIES.map((st) => new SellerAgent(ctx, st, cfg.sellers[st.key]));
const trader = new TraderAgent(ctx, cfg.trader);
const keeper = new Keeper(ctx, sellers, trader);
const app = createServer(ctx, sellers, trader, keeper);
mountMcp(app, ctx, sellers, trader, keeper);
app.listen(cfg.port, () => {
  console.log(`[desk] listening on :${cfg.port} · chain ${cfg.deployment.chainId} · book ${cfg.deployment.book} · HSP ${cfg.hsp.url}`);
  keeper.start();
});
