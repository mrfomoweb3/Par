/** Boots the Par agent: store, memory, chain readers, the LangGraph loop, shadow mode, API. */
import { resolve } from "node:path";
import { Chain, decodeRules, parseEnvFile, repoRoot, tryLoadDeployed } from "@par/chain";
import { TESTNET_ASSETS } from "@par/shared";
import { startApi } from "./api.js";
import { runAttack } from "./attack.js";
import { Bus } from "./bus.js";
import { hasClaudeCredentials, loadEnv } from "./env.js";
import { Executor } from "./executor.js";
import { buildGraph } from "./graph.js";
import { Incidents } from "./incidents.js";
import { log } from "./log.js";
import { MarketSim } from "./market-sim.js";
import { Lessons } from "./memory.js";
import { Observer } from "./observe.js";
import { Owner } from "./owner.js";
import { Reasoner } from "./reason.js";
import { PegHistory } from "./score.js";
import { REFLECTOR_MAINNET_DEFAULT, Shadow } from "./shadow.js";
import { openStore } from "./store.js";

async function main(): Promise<void> {
  const root = repoRoot();
  const fileEnv = parseEnvFile(resolve(root, ".env"));
  // Claude credentials may live in the repo .env too; the SDK reads process.env.
  for (const k of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"] as const) {
    if (!process.env[k] && fileEnv[k]) process.env[k] = fileEnv[k];
  }
  const env = loadEnv();
  log.level = env.LOG_LEVEL;

  const bus = new Bus();
  const store = await openStore(env.DATABASE_URL);
  const control = { paused: false };
  const soft = { amberActMin: 30 };
  const stops: (() => void | Promise<void>)[] = [];

  // ---- mainnet shadow (read-only), runs in both modes
  const shadow = new Shadow(env.MAINNET_RPC_URL, env.REFLECTOR_MAINNET ?? REFLECTOR_MAINNET_DEFAULT, (e) => {
    bus.shadowEvent(e);
    void store.shadow(e).catch(() => undefined);
  });
  const shadowLoop = async (): Promise<void> => {
    await shadow.tick();
    const t = setTimeout(() => void shadowLoop(), 60_000);
    stops.push(() => clearTimeout(t));
  };
  void shadowLoop();

  // ---- testnet live loop
  const d = tryLoadDeployed(root);
  const deployedFile = parseEnvFile(resolve(root, ".env.deployed"));
  const rules = decodeRules(deployedFile.AGENT_RULES);
  const account = d?.DEMO_ACCOUNT ?? "";
  const chain = new Chain();
  const claude = hasClaudeCredentials();
  if (!claude) log.warn("No Claude credentials: AMBER decisions use the labelled rule-based fallback");

  let sim: MarketSim | null = null;
  let executor: Executor | null = null;
  let owner: Owner | null = null;

  if (env.AGENT_MODE === "live" && d && account) {
    if (env.AGENT_SECRET_KEY) executor = new Executor(chain, d, account, env.AGENT_SECRET_KEY, rules);
    if (env.ADMIN_SECRET_KEY && env.MM_SECRET_KEY && env.DEMO_CONTROLS) {
      sim = new MarketSim(env.ADMIN_SECRET_KEY, env.MM_SECRET_KEY, (text) => bus.think(bus.state?.tick ?? 0, "observe", text));
      if (env.FEEDER) sim.startFeeder(env.FEEDER_MS);
      stops.push(() => sim?.stop());
    }
    if (env.OWNER_SECRET_KEY) owner = new Owner(chain, d, account, env.OWNER_SECRET_KEY, d.AGENT_PUBLIC_KEY, rules);

    const lessons = new Lessons(store, env.MEM0_API_KEY, account);
    const graph = buildGraph({
      mode: env.AGENT_MODE,
      account,
      observer: new Observer(chain, d, account, rules),
      executor,
      reasoner: new Reasoner(chain, d, env.PAR_MODEL, env.PAR_REASON_EFFORT, claude),
      lessons,
      incidents: new Incidents(),
      store,
      bus,
      history: new PegHistory(),
      control,
      soft,
    });

    let tick = 0;
    let failures = 0;
    let stopped = false;
    const loop = async (): Promise<void> => {
      if (stopped) return;
      tick++;
      try {
        await graph.invoke({ tick, raw: null, world: null, next: "idle", plan: null, planSource: null, report: null });
        failures = 0;
      } catch (e) {
        failures++;
        log.error({ err: String(e), tick }, "tick failed");
        bus.think(tick, "error", `Tick failed (${String(e instanceof Error ? e.message : e).slice(0, 160)}); retrying.`);
      }
      // Back off on repeated RPC failures, up to a minute.
      const wait = Math.min(60_000, env.TICK_MS * 2 ** Math.min(failures, 4));
      const t = setTimeout(() => void loop(), wait);
      stops.push(() => clearTimeout(t));
    };
    stops.push(() => {
      stopped = true;
    });
    void loop();
    log.info({ account, rules: Object.keys(rules).length, claude, memory: lessons.backend, store: store.kind }, "live loop started (testnet)");
  } else if (env.AGENT_MODE === "live") {
    log.warn("No deployment found (.env.deployed) or no DEMO_ACCOUNT: running shadow mode only");
  }

  const stopApi = await startApi(env.PORT, {
    bus,
    store,
    control,
    soft,
    sim,
    demoControls: env.DEMO_CONTROLS,
    adminToken: env.ADMIN_TOKEN,
    corsOrigin: env.CORS_ORIGIN,
    info: () => ({
      mode: env.AGENT_MODE,
      network: "testnet",
      account: account || null,
      claude: claude ? env.PAR_MODEL : null,
      store: store.kind,
      memory: env.MEM0_API_KEY ? "mem0" : store.kind,
      feeder: Boolean(sim) && env.FEEDER,
      agentKey: Boolean(executor),
      shadow: { oracle: env.REFLECTOR_MAINNET ?? REFLECTOR_MAINNET_DEFAULT, readings: shadow.readings, error: shadow.lastError },
    }),
    attack:
      executor && d && env.ATTACKER_PUBLIC_KEY
        ? async (name) => {
            const tx = await runAttack(chain, d, executor as Executor, env.ATTACKER_PUBLIC_KEY ?? "", name);
            bus.tx(tx);
            void store.tx(tx).catch(() => undefined);
            bus.think(bus.state?.tick ?? 0, "act", `${tx.summary} → ${tx.status}${tx.error ? `: ${tx.error.name} — ${tx.error.message}` : ""}`);
            return tx;
          }
        : null,
    revoke: owner
      ? async () => {
          const n = await (owner as Owner).revoke((t) => bus.tx(t));
          bus.think(bus.state?.tick ?? 0, "route", `Owner revoked the agent: ${n} permission rule(s) removed on-chain.`);
          return n;
        }
      : null,
    rehire: owner
      ? async () => {
          await (owner as Owner).rehire((m) => bus.think(bus.state?.tick ?? 0, "route", `rehire: ${m}`));
        }
      : null,
    faucet: sim
      ? async (to) => {
          const amounts = Object.fromEntries(TESTNET_ASSETS.filter((a) => a.kind === "stable").map((a) => [a.symbol, 1_000]));
          await (sim as MarketSim).faucet(to, amounts);
        }
      : null,
  });
  log.info({ port: env.PORT }, "api listening");

  const shutdown = async (): Promise<void> => {
    log.info("shutting down");
    for (const s of stops) await s();
    await stopApi();
    await store.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main().catch((e: unknown) => {
  log.fatal({ err: String(e) }, "agent failed to start");
  process.exit(1);
});
