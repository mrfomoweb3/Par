/** Boots the Par agent: store, memory, chain readers, the LangGraph loop, shadow mode, API. */
import { resolve } from "node:path";
import { CANONICAL, Chain, decodeRules, encodeRules, parseEnvFile, repoRoot, sv, tryLoadDeployed, type Deployed } from "@par/chain";
import { TESTNET_ASSETS } from "@par/shared";
import { startApi } from "./api.js";
import { configureIdle, onWake, pace } from "./activity.js";
import { runAttack } from "./attack.js";
import { Bus } from "./bus.js";
import { loadEnv, resolveProvider } from "./env.js";
import { Executor } from "./executor.js";
import { buildGraph } from "./graph.js";
import { Incidents } from "./incidents.js";
import { log } from "./log.js";
import { MarketSim } from "./market-sim.js";
import { Lessons } from "./memory.js";
import { Observer } from "./observe.js";
import { Owner, persistDeployed } from "./owner.js";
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
  configureIdle(env.IDLE_AFTER_MS);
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
  let shadowTimer: ReturnType<typeof setTimeout> | null = null;
  const shadowLoop = async (): Promise<void> => {
    if (shadowTimer) clearTimeout(shadowTimer);
    shadowTimer = null;
    await shadow.tick();
    shadowTimer = setTimeout(() => void shadowLoop(), pace(60_000, env.IDLE_SHADOW_MS));
  };
  void shadowLoop();
  stops.push(() => {
    if (shadowTimer) clearTimeout(shadowTimer);
  });
  // Leaving idle mode: read mainnet now rather than at the end of a long idle wait.
  stops.push(onWake(() => shadowTimer && void shadowLoop()));

  // ---- testnet live loop
  const d = tryLoadDeployed(root);
  const deployedFile = parseEnvFile(resolve(root, ".env.deployed"));
  const chain = new Chain();
  const provider = resolveProvider(env);
  const modelId = provider === "groq" ? env.GROQ_MODEL : env.PAR_MODEL;
  const modelLabel = provider === "claude" ? env.PAR_MODEL : provider === "groq" ? `${env.GROQ_MODEL} (Groq)` : null;
  if (!provider) log.warn("No model configured (Claude credentials or GROQ_API_KEY): AMBER decisions use the labelled rule-based fallback");
  else log.info({ provider, model: modelId }, "AMBER decisions use a model");

  let sim: MarketSim | null = null;
  if (env.AGENT_MODE === "live" && d && env.ADMIN_SECRET_KEY && env.MM_SECRET_KEY && env.DEMO_CONTROLS) {
    sim = new MarketSim(env.ADMIN_SECRET_KEY, env.MM_SECRET_KEY, (text) => bus.think(bus.state?.tick ?? 0, "observe", text));
    if (env.FEEDER) sim.startFeeder(env.FEEDER_MS, env.IDLE_FEEDER_MS);
    stops.push(() => sim?.stop());
  }

  /** One watched account: its observer, executor and tick loop. Replaced when a new account hires Par. */
  interface Live {
    account: string;
    rules: Record<string, number>;
    executor: Executor | null;
    owner: Owner | null;
    stop: () => void;
  }
  let live: Live | null = null;

  const startLive = (deployed: Deployed, account: string, rules: Record<string, number>): Live => {
    const executor = env.AGENT_SECRET_KEY ? new Executor(chain, deployed, account, env.AGENT_SECRET_KEY, rules) : null;
    // The headless demo account's owner key stands in for a passkey; web accounts revoke with their own passkey.
    const owner =
      env.OWNER_SECRET_KEY && account === deployed.DEMO_ACCOUNT
        ? new Owner(chain, deployed, account, env.OWNER_SECRET_KEY, deployed.AGENT_PUBLIC_KEY, rules)
        : null;
    const lessons = new Lessons(store, env.MEM0_API_KEY, account);
    const graph = buildGraph({
      mode: env.AGENT_MODE,
      account,
      observer: new Observer(chain, deployed, account, rules),
      executor,
      reasoner: new Reasoner(chain, deployed, { provider, model: modelId, effort: env.PAR_REASON_EFFORT, groqApiKey: env.GROQ_API_KEY }),
      lessons,
      incidents: new Incidents(),
      store,
      bus,
      history: new PegHistory(),
      control,
      soft,
    });

    let tick = bus.state?.tick ?? 0;
    let failures = 0;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const loop = async (): Promise<void> => {
      if (stopped) return;
      timer = null; // non-null only while waiting, so a wake-up never starts a second tick
      tick++;
      try {
        await graph.invoke({ tick, raw: null, world: null, next: "idle", plan: null, planSource: null, report: null });
        failures = 0;
      } catch (e) {
        failures++;
        log.error({ err: String(e), tick }, "tick failed");
        bus.think(tick, "error", `Tick failed (${String(e instanceof Error ? e.message : e).slice(0, 160)}); retrying.`);
      }
      if (stopped) return;
      // Back off on repeated RPC failures, up to a minute; tick slower while nobody is watching.
      const wait = Math.max(Math.min(60_000, env.TICK_MS * 2 ** Math.min(failures, 4)), pace(env.TICK_MS, env.IDLE_TICK_MS));
      timer = setTimeout(() => void loop(), wait);
    };
    void loop();
    // A visitor arriving during an idle wait gets a fresh tick at once.
    const offWake = onWake(() => {
      if (timer && !stopped) {
        clearTimeout(timer);
        timer = null;
        void loop();
      }
    });
    log.info({ account, rules: Object.keys(rules).length, provider, memory: lessons.backend, store: store.kind }, "live loop started (testnet)");
    return {
      account,
      rules,
      executor,
      owner,
      stop: () => {
        stopped = true;
        offWake();
        if (timer) clearTimeout(timer);
      },
    };
  };

  // A hosted container has no .env.deployed at first: the watched account and its rules can come from env.
  const watched = deployedFile.WATCH_ACCOUNT ?? process.env.WATCH_ACCOUNT ?? d?.DEMO_ACCOUNT ?? "";
  if (env.AGENT_MODE === "live" && d && watched) {
    live = startLive(d, watched, decodeRules(deployedFile.AGENT_RULES ?? process.env.AGENT_RULES));
  } else if (env.AGENT_MODE === "live") {
    log.warn("No deployment found (.env.deployed) or no account to watch: running shadow mode only");
  }
  stops.push(() => live?.stop());

  /**
   * A web account hired Par with its passkey. Every rule id is checked on-chain
   * before the agent switches to it; it gains no power the chain didn't grant.
   */
  const watch = async (account: string, rules: Record<string, number>): Promise<void> => {
    if (!d) throw new Error("no deployment");
    const ids = Object.values(rules);
    if (ids.length === 0) throw new Error("no rules given");
    await Promise.all(ids.map((id) => chain.read(account, "get_context_rule", [sv.u32(id)])));
    live?.stop();
    live = startLive(d, account, { ...rules });
    persistDeployed({ WATCH_ACCOUNT: account, AGENT_RULES: encodeRules(rules) });
    bus.think(bus.state?.tick ?? 0, "route", `Now watching ${account.slice(0, 6)}…${account.slice(-4)} (${ids.length} permission rules verified on-chain).`);
  };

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
      account: live?.account ?? null,
      // `model` names whichever provider plans AMBER; `claude` is kept for older dashboards.
      model: modelLabel,
      claude: modelLabel,
      store: store.kind,
      memory: env.MEM0_API_KEY ? "mem0" : store.kind,
      feeder: Boolean(sim) && env.FEEDER,
      agentKey: Boolean(live?.executor),
      shadow: { oracle: env.REFLECTOR_MAINNET ?? REFLECTOR_MAINNET_DEFAULT, readings: shadow.readings, error: shadow.lastError },
    }),
    attack:
      d && env.AGENT_SECRET_KEY && env.ATTACKER_PUBLIC_KEY
        ? async (name) => {
            const exec = live?.executor;
            if (!exec) throw new Error("no account is being watched");
            const tx = await runAttack(chain, d, exec, env.ATTACKER_PUBLIC_KEY ?? "", name);
            bus.tx(tx);
            void store.tx(tx).catch(() => undefined);
            bus.think(bus.state?.tick ?? 0, "act", `${tx.summary} → ${tx.status}${tx.error ? `: ${tx.error.name}: ${tx.error.message}` : ""}`);
            return tx;
          }
        : null,
    revoke: env.OWNER_SECRET_KEY
      ? async () => {
          const owner = live?.owner;
          if (!owner) throw new Error("this account is revoked with its owner's passkey, in the web app");
          const n = await owner.revoke((t) => bus.tx(t));
          bus.think(bus.state?.tick ?? 0, "route", `Owner revoked the agent: ${n} permission rule(s) removed on-chain.`);
          return n;
        }
      : null,
    rehire: env.OWNER_SECRET_KEY
      ? async () => {
          const owner = live?.owner;
          if (!owner) throw new Error("this account hires Par with its owner's passkey, in the web app");
          await owner.rehire((m) => bus.think(bus.state?.tick ?? 0, "route", `rehire: ${m}`));
        }
      : null,
    faucet: sim
      ? async (to) => {
          const amounts = Object.fromEntries(TESTNET_ASSETS.filter((a) => a.kind === "stable").map((a) => [a.symbol, 1_000]));
          await (sim as MarketSim).faucet(to, amounts);
        }
      : null,
    watch,
    deployment: () =>
      d
        ? {
            network: "testnet",
            rpcUrl: CANONICAL.testnet.rpcUrl,
            passphrase: CANONICAL.testnet.passphrase,
            contracts: d,
            watching: live?.account ?? null,
            faucet: Boolean(sim),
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
