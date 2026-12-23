/** In-process event bus feeding SSE clients, plus short ring buffers for /state. */
import { randomUUID } from "node:crypto";
import type { Band, Incident, ShadowEvent, StreamEvent, Thought, ThoughtKind, TxRecord, WorldState } from "@par/shared";

type Listener = (e: StreamEvent) => void;

export class Bus {
  private listeners = new Set<Listener>();
  state: WorldState | null = null;
  thoughts: Thought[] = [];
  txs: TxRecord[] = [];
  incidents: Incident[] = [];
  shadow: ShadowEvent[] = [];

  on(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private emit(e: StreamEvent): void {
    for (const l of this.listeners) l(e);
  }

  setState(s: WorldState): void {
    this.state = s;
    this.emit({ type: "state", state: s });
  }

  think(tick: number, kind: ThoughtKind, text: string, band?: Band): Thought {
    const t: Thought = { id: randomUUID(), ts: Date.now(), tick, kind, text, ...(band ? { band } : {}) };
    this.thoughts = [t, ...this.thoughts].slice(0, 300);
    this.emit({ type: "thought", thought: t });
    return t;
  }

  tx(t: TxRecord): void {
    this.txs = [t, ...this.txs.filter((x) => x.id !== t.id)].slice(0, 200);
    this.emit({ type: "tx", tx: t });
  }

  incident(i: Incident): void {
    this.incidents = [i, ...this.incidents.filter((x) => x.id !== i.id)].slice(0, 50);
    this.emit({ type: "incident", incident: i });
  }

  shadowEvent(e: ShadowEvent): void {
    this.shadow = [e, ...this.shadow].slice(0, 200);
    this.emit({ type: "shadow", event: e });
  }
}
