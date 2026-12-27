/**
 * HTTP API for the dashboard.
 *   GET  /health            liveness + what is configured
 *   GET  /state             latest world + recent thoughts, txs, incidents, shadow events
 *   GET  /incidents         recent incidents (store-backed)
 *   GET  /stream            Server-Sent Events: state, thought, tx, incident, shadow
 *   POST /policy            agent-side soft limits (never wider than the on-chain policy)
 *   POST /pause | /resume   stop / start acting (watching continues)
 *   POST /admin/*           testnet demo controls: chaos, attack, revoke, rehire, faucet
 */
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import { z } from "zod";
import type { StreamEvent, TxRecord } from "@par/shared";
import { ATTACKS, type AttackName } from "./attack.js";
import type { Bus } from "./bus.js";
import type { MarketSim } from "./market-sim.js";
import type { Store } from "./store.js";
import { streamClosed, streamOpened, touch } from "./activity.js";

export interface ApiDeps {
  bus: Bus;
  store: Store;
  control: { paused: boolean };
  soft: { amberActMin: number };
  sim: MarketSim | null;
  info: () => Record<string, unknown>;
  attack: ((name: AttackName) => Promise<TxRecord>) | null;
  revoke: (() => Promise<number>) | null;
  rehire: (() => Promise<void>) | null;
  faucet: ((to: string) => Promise<void>) | null;
  /** Switch the agent to an account that hired it (rule ids verified on-chain). */
  watch: (account: string, rules: Record<string, number>) => Promise<void>;
  /** Public contract IDs for the web app's onboarding. */
  deployment: () => Record<string, unknown> | null;
  demoControls: boolean;
  adminToken: string | undefined;
  corsOrigin: string;
}

const SoftPolicy = z.object({ amberActMin: z.number().int().min(30).max(69) }).strict();
const Depeg = z.object({ asset: z.string().default("tPYUSD"), to: z.number().min(0.5).max(0.999).default(0.88), overSecs: z.number().int().min(20).max(600).default(90) });
const Outage = z.object({ oracle: z.number().int().min(0).max(3).default(1) });
const Bankrun = z.object({ asset: z.string().default("tUSDC") });
const Watch = z
  .object({
    account: z.string().regex(/^C[A-Z2-7]{55}$/),
    rules: z.record(z.string().regex(/^C[A-Z2-7]{55}$/), z.number().int().min(0)),
  })
  .strict();
const Faucet = z.object({ to: z.string().regex(/^[GC][A-Z2-7]{55}$/) });

export async function startApi(port: number, deps: ApiDeps): Promise<() => Promise<void>> {
  const app = Fastify({ logger: false });
  await app.register(cors, { origin: deps.corsOrigin.split(",").map((s) => s.trim()) });
  // Any real visitor wakes the agent from idle mode; uptime checks on /health do not.
  app.addHook("onRequest", async (req) => {
    if (!req.url.startsWith("/health")) touch();
  });

  const admin = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (!deps.demoControls) {
      void reply.code(403).send({ error: "demo controls are off" });
      return false;
    }
    if (deps.adminToken && req.headers.authorization !== `Bearer ${deps.adminToken}`) {
      void reply.code(401).send({ error: "admin token required" });
      return false;
    }
    return true;
  };

  app.get("/health", async () => ({ ok: true, ...deps.info() }));

  app.get("/state", async () => ({
    state: deps.bus.state,
    thoughts: deps.bus.thoughts.slice(0, 80),
    txs: deps.bus.txs.slice(0, 60),
    incidents: deps.bus.incidents.slice(0, 20),
    shadow: deps.bus.shadow.slice(0, 60),
    control: deps.control,
    soft: deps.soft,
    scenario: deps.sim?.status ?? null,
    info: deps.info(),
  }));

  app.get("/deployment", async (_req, reply) => {
    const dep = deps.deployment();
    return dep ?? reply.code(503).send({ error: "no testnet deployment" });
  });

  // Testnet demo: any visitor's new account can take over the single agent.
  // Gated like the other demo controls; see SECURITY.md.
  app.post("/account", async (req, reply) => {
    if (!admin(req, reply)) return reply;
    const b = Watch.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: b.error.issues });
    try {
      await deps.watch(b.data.account, b.data.rules);
      return { watching: b.data.account };
    } catch (e) {
      return reply.code(409).send({ error: `could not verify the agent's rules on that account: ${String(e instanceof Error ? e.message : e).slice(0, 200)}` });
    }
  });

  app.get("/incidents", async () => ({ incidents: await deps.store.recentIncidents(50) }));

  app.get("/stream", (req, reply) => {
    reply.raw.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "access-control-allow-origin": reply.getHeader("access-control-allow-origin")?.toString() ?? "*",
    });
    const send = (e: StreamEvent): void => {
      reply.raw.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    };
    if (deps.bus.state) send({ type: "state", state: deps.bus.state });
    const off = deps.bus.on(send);
    streamOpened();
    const ping = setInterval(() => reply.raw.write(": ping\n\n"), 15_000);
    req.raw.on("close", () => {
      clearInterval(ping);
      off();
      streamClosed();
    });
  });

  app.post("/policy", async (req, reply) => {
    const p = SoftPolicy.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: p.error.issues });
    deps.soft.amberActMin = p.data.amberActMin;
    return { soft: deps.soft, note: "On-chain limits change only when the owner re-hires with their passkey." };
  });

  app.post("/pause", async () => {
    deps.control.paused = true;
    return deps.control;
  });
  app.post("/resume", async () => {
    deps.control.paused = false;
    return deps.control;
  });

  app.post("/admin/chaos/:name", async (req, reply) => {
    if (!admin(req, reply)) return reply;
    const sim = deps.sim;
    if (!sim) return reply.code(503).send({ error: "market controls need ADMIN_SECRET_KEY and MM_SECRET_KEY" });
    const name = (req.params as { name: string }).name;
    try {
      if (name === "depeg") {
        const b = Depeg.parse(req.body ?? {});
        sim.depeg(b.asset, b.to, b.overSecs);
      } else if (name === "outage") sim.outage(Outage.parse(req.body ?? {}).oracle);
      else if (name === "bankrun") sim.bankrun(Bankrun.parse(req.body ?? {}).asset);
      else if (name === "reset") sim.reset();
      else return reply.code(404).send({ error: "unknown scenario" });
      return { started: name, status: sim.status };
    } catch (e) {
      return reply.code(409).send({ error: String(e instanceof Error ? e.message : e) });
    }
  });

  app.get("/admin/attacks", async () => ({ attacks: ATTACKS }));

  app.post("/admin/attack/:name", async (req, reply) => {
    if (!admin(req, reply)) return reply;
    const name = (req.params as { name: string }).name as AttackName;
    if (!(name in ATTACKS)) return reply.code(404).send({ error: "unknown attack" });
    if (!deps.attack) return reply.code(503).send({ error: "attack demo needs the agent key and an attacker address" });
    const tx = await deps.attack(name);
    return { tx };
  });

  app.post("/admin/revoke", async (req, reply) => {
    if (!admin(req, reply)) return reply;
    if (!deps.revoke) return reply.code(503).send({ error: "revoke needs the demo owner key" });
    return { removed: await deps.revoke() };
  });

  app.post("/admin/rehire", async (req, reply) => {
    if (!admin(req, reply)) return reply;
    if (!deps.rehire) return reply.code(503).send({ error: "rehire needs the demo owner key" });
    await deps.rehire();
    return { ok: true };
  });

  app.post("/admin/faucet", async (req, reply) => {
    if (!admin(req, reply)) return reply;
    if (!deps.faucet) return reply.code(503).send({ error: "faucet needs ADMIN_SECRET_KEY" });
    const b = Faucet.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "expected { to: G... or C... }" });
    await deps.faucet(b.data.to);
    return { ok: true };
  });

  await app.listen({ port, host: "0.0.0.0" });
  return () => app.close();
}
