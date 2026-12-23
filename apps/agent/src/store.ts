/**
 * Persistence. Postgres when DATABASE_URL is set; otherwise the agent runs
 * on in-memory ring buffers and says so in its logs and /state.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";
import { repoRoot } from "@par/chain";
import type { Incident, Plan, ShadowEvent, TxRecord, WorldState } from "@par/shared";
import { log } from "./log.js";

export interface Store {
  readonly kind: "postgres" | "memory";
  tick(state: WorldState): Promise<void>;
  incident(i: Incident): Promise<void>;
  plan(hash: string, tick: number, source: "llm" | "reflex", plan: Plan): Promise<void>;
  tx(t: TxRecord): Promise<void>;
  shadow(e: ShadowEvent): Promise<void>;
  lesson(text: string): Promise<void>;
  lessons(limit: number): Promise<string[]>;
  recentIncidents(limit: number): Promise<Incident[]>;
  recentTxs(limit: number): Promise<TxRecord[]>;
  close(): Promise<void>;
}

class MemoryStore implements Store {
  readonly kind = "memory" as const;
  private incidents = new Map<string, Incident>();
  private txs: TxRecord[] = [];
  private notes: string[] = [];
  async tick(): Promise<void> {}
  async incident(i: Incident): Promise<void> {
    this.incidents.set(i.id, i);
  }
  async plan(): Promise<void> {}
  async tx(t: TxRecord): Promise<void> {
    this.txs = [t, ...this.txs.filter((x) => x.id !== t.id)].slice(0, 200);
  }
  async shadow(): Promise<void> {}
  async lesson(text: string): Promise<void> {
    this.notes = [text, ...this.notes].slice(0, 50);
  }
  async lessons(limit: number): Promise<string[]> {
    return this.notes.slice(0, limit);
  }
  async recentIncidents(limit: number): Promise<Incident[]> {
    return [...this.incidents.values()].sort((a, b) => b.startedAt - a.startedAt).slice(0, limit);
  }
  async recentTxs(limit: number): Promise<TxRecord[]> {
    return this.txs.slice(0, limit);
  }
  async close(): Promise<void> {}
}

class PgStore implements Store {
  readonly kind = "postgres" as const;
  constructor(private readonly pool: pg.Pool) {}

  private async q(text: string, values: unknown[]): Promise<pg.QueryResult> {
    return this.pool.query(text, values);
  }

  async tick(s: WorldState): Promise<void> {
    await this.q(
      "insert into ticks (tick, ts, mode, worst_symbol, worst_band, worst_score, total_usd) values ($1,$2,$3,$4,$5,$6,$7) on conflict (tick) do nothing",
      [s.tick, s.ts, s.mode, s.worst?.symbol ?? null, s.worst?.band ?? null, s.worst?.score ?? null, s.totalUsd],
    );
    for (const a of s.assets) {
      await this.q(
        "insert into scores (tick, symbol, score, band, signals) values ($1,$2,$3,$4,$5) on conflict do nothing",
        [s.tick, a.symbol, a.risk.score, a.risk.band, JSON.stringify(a.risk.signals)],
      );
    }
  }
  async incident(i: Incident): Promise<void> {
    await this.q(
      "insert into incidents (id, body) values ($1,$2) on conflict (id) do update set body = excluded.body, updated_at = now()",
      [i.id, JSON.stringify(i)],
    );
  }
  async plan(hash: string, tick: number, source: string, plan: Plan): Promise<void> {
    await this.q("insert into plans (hash, tick, source, body) values ($1,$2,$3,$4) on conflict do nothing", [
      hash,
      tick,
      source,
      JSON.stringify(plan),
    ]);
  }
  async tx(t: TxRecord): Promise<void> {
    await this.q("insert into txs (id, body) values ($1,$2) on conflict (id) do update set body = excluded.body", [
      t.id,
      JSON.stringify(t),
    ]);
  }
  async shadow(e: ShadowEvent): Promise<void> {
    await this.q("insert into shadow_events (id, body) values ($1,$2) on conflict do nothing", [e.id, JSON.stringify(e)]);
  }
  async lesson(text: string): Promise<void> {
    await this.q("insert into lessons (text) values ($1)", [text]);
  }
  async lessons(limit: number): Promise<string[]> {
    const r = await this.q("select text from lessons order by id desc limit $1", [limit]);
    return r.rows.map((row: { text: string }) => row.text);
  }
  async recentIncidents(limit: number): Promise<Incident[]> {
    const r = await this.q("select body from incidents order by updated_at desc limit $1", [limit]);
    return r.rows.map((row: { body: Incident }) => row.body);
  }
  async recentTxs(limit: number): Promise<TxRecord[]> {
    const r = await this.q("select body from txs order by created_at desc limit $1", [limit]);
    return r.rows.map((row: { body: TxRecord }) => row.body);
  }
  async close(): Promise<void> {
    await this.pool.end();
  }
}

export async function openStore(url: string | undefined): Promise<Store> {
  if (!url) {
    log.warn("DATABASE_URL not set: history is in memory only and resets on restart");
    return new MemoryStore();
  }
  const pool = new pg.Pool({ connectionString: url, max: 5 });
  await pool.query(readFileSync(resolve(repoRoot(), "infra/schema.sql"), "utf8"));
  log.info("postgres store ready");
  return new PgStore(pool);
}
