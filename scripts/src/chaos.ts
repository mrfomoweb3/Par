/**
 * TESTNET ONLY. Market chaos for the demo, run through the agent's admin API
 * (the agent owns the market-maker queue and the mock oracle feeder).
 *
 *   pnpm chaos depeg tPYUSD --to 0.88 --over 90s
 *   pnpm chaos outage 1            # freezes one oracle (index 0-3)
 *   pnpm chaos bankrun tUSDC       # yield utilization → 99%
 *   pnpm chaos reset
 */
import { flags, post } from "./agent-api.js";

async function main(): Promise<void> {
  const [cmd, arg, ...rest] = process.argv.slice(2);
  const f = flags(rest);
  let r: unknown;
  switch (cmd) {
    case "depeg":
      r = await post("/admin/chaos/depeg", {
        asset: arg ?? "tPYUSD",
        to: Number(f.to ?? 0.88),
        overSecs: Number((f.over ?? "90").replace(/s$/, "")),
      });
      break;
    case "outage":
      r = await post("/admin/chaos/outage", { oracle: Number(arg ?? 1) });
      break;
    case "bankrun":
      r = await post("/admin/chaos/bankrun", { asset: arg ?? "tUSDC" });
      break;
    case "reset":
      r = await post("/admin/chaos/reset");
      break;
    default:
      console.error("usage: chaos depeg <asset> --to 0.88 --over 90s | outage <oracle 0-3> | bankrun <asset> | reset");
      process.exit(2);
  }
  console.log(JSON.stringify(r, null, 2));
}

main().catch((e: unknown) => {
  console.error(String(e instanceof Error ? e.message : e));
  process.exit(1);
});
