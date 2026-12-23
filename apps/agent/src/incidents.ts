/**
 * Incidents and the counterfactual. An incident opens when a held asset
 * leaves GREEN and closes after it has been GREEN for a few ticks. Losses
 * are measured, not modelled, against the exit price available when the
 * warning began (so ordinary pool fees do not count as depeg losses):
 *  - passive holder: units held at the start × (start exit − worst exit)
 *  - Par: executed swaps (value in at the start exit price − value out)
 *         + whatever is still held × (start exit − current exit)
 */
import { randomUUID } from "node:crypto";
import { type Band, type ExecutedSwap, type Incident, type WorldState } from "@par/shared";

const CALM_TICKS_TO_CLOSE = 3;
const rank: Record<Band, number> = { GREEN: 0, AMBER: 1, RED: 2 };
const cents = (x: number): number => Math.round(x * 100) / 100;

interface Open {
  incident: Incident;
  startUnits: number;
  startExit: number;
  worstExit: number;
  swaps: ExecutedSwap[];
  calm: number;
}

export class Incidents {
  private open = new Map<string, Open>();

  /** Updates incidents from a new world. Returns incidents that changed. */
  update(world: WorldState): { changed: Incident[]; closed: Incident[] } {
    const changed: Incident[] = [];
    const closed: Incident[] = [];
    for (const a of world.assets) {
      const held = a.wallet + a.inYield;
      const exit = a.pool && a.pool.exitPrice > 0 ? a.pool.exitPrice : (a.price ?? 1);
      let o = this.open.get(a.symbol);
      if (!o && a.risk.band !== "GREEN" && held > 0.01) {
        o = {
          incident: {
            id: randomUUID(),
            asset: a.symbol,
            startedAt: world.ts,
            endedAt: null,
            peakScore: a.risk.score,
            band: a.risk.band,
            actions: [],
            agentLossUsd: 0,
            passiveLossUsd: 0,
            lossAvoidedUsd: 0,
            journalTx: null,
            planHash: null,
          },
          startUnits: held,
          startExit: exit,
          worstExit: exit,
          swaps: [],
          calm: 0,
        };
        this.open.set(a.symbol, o);
      }
      if (!o) continue;
      o.worstExit = Math.min(o.worstExit, exit);
      o.incident.peakScore = Math.max(o.incident.peakScore, a.risk.score);
      if (rank[a.risk.band] > rank[o.incident.band]) o.incident.band = a.risk.band;
      o.calm = a.risk.band === "GREEN" ? o.calm + 1 : 0;

      const base = o.startExit;
      const realised = o.swaps.reduce((acc, sw) => acc + sw.amountIn * base - sw.amountOut * sw.priceOut, 0);
      const stillHeld = held * Math.max(0, base - exit);
      const agent = cents(Math.max(0, realised + stillHeld));
      const passive = cents(o.startUnits * Math.max(0, base - o.worstExit));
      o.incident.agentLossUsd = agent;
      o.incident.passiveLossUsd = passive;
      o.incident.lossAvoidedUsd = cents(passive - agent);

      if (o.calm >= CALM_TICKS_TO_CLOSE) {
        o.incident.endedAt = world.ts;
        closed.push(o.incident);
        this.open.delete(a.symbol);
      }
      changed.push(o.incident);
    }
    return { changed, closed };
  }

  /** Attributes executed swaps and actions to the asset's open incident. */
  attribute(symbol: string, swaps: ExecutedSwap[], actions: string[], planHash: string): Incident | null {
    const o = this.open.get(symbol);
    if (!o) return null;
    o.swaps.push(...swaps);
    o.incident.actions.push(...actions);
    o.incident.planHash = planHash;
    return o.incident;
  }

  setJournal(symbol: string, hash: string | null): void {
    const o = this.open.get(symbol);
    if (o && hash) o.incident.journalTx = hash;
  }

  openFor(symbol: string): Incident | null {
    return this.open.get(symbol)?.incident ?? null;
  }
}
