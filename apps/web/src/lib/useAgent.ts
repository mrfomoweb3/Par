"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Incident, ShadowEvent, StreamEvent, Thought, TxRecord, WorldState } from "@par/shared";

export const AGENT_URL = process.env.NEXT_PUBLIC_AGENT_URL ?? "http://localhost:8787";

export interface ScenarioStatus {
  name: string | null;
  asset: string | null;
  step: string;
  running: boolean;
}

export interface AgentInfo {
  mode: "live" | "shadow";
  account: string | null;
  /** The model planning AMBER decisions, e.g. "claude-opus-5-5" or "openai/gpt-oss-120b (Groq)"; null = rule-based fallback. */
  model?: string | null;
  claude: string | null;
  store: string;
  memory: string;
  feeder: boolean;
  agentKey: boolean;
  shadow: { oracle: string; readings: { asset: string; contract: string; price: number; timestamp: number }[]; error: string | null };
}

export interface AgentSnapshot {
  state: WorldState | null;
  thoughts: Thought[];
  txs: TxRecord[];
  incidents: Incident[];
  shadow: ShadowEvent[];
  control: { paused: boolean };
  scenario: ScenarioStatus | null;
  info: AgentInfo | null;
}

export type Connection = "connecting" | "live" | "offline";

const EMPTY: AgentSnapshot = { state: null, thoughts: [], txs: [], incidents: [], shadow: [], control: { paused: false }, scenario: null, info: null };

const upsert = <T extends { id: string }>(list: T[], item: T, max: number): T[] => [item, ...list.filter((x) => x.id !== item.id)].slice(0, max);

export function useAgent() {
  const [snap, setSnap] = useState<AgentSnapshot>(EMPTY);
  const [conn, setConn] = useState<Connection>("connecting");
  const es = useRef<EventSource | null>(null);

  const refresh = useCallback(async () => {
    try {
      const r = await fetch(`${AGENT_URL}/state`, { cache: "no-store" });
      if (!r.ok) throw new Error(String(r.status));
      const s = (await r.json()) as AgentSnapshot;
      setSnap(s);
      return true;
    } catch {
      return false;
    }
  }, []);

  useEffect(() => {
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let poll: ReturnType<typeof setInterval> | null = null;

    const connect = async () => {
      const ok = await refresh();
      if (closed) return;
      if (!ok) {
        setConn("offline");
        retry = setTimeout(connect, 5_000);
        return;
      }
      const src = new EventSource(`${AGENT_URL}/stream`);
      es.current = src;
      src.onopen = () => setConn("live");
      src.onerror = () => {
        setConn("offline");
        src.close();
        if (!closed) retry = setTimeout(connect, 5_000);
      };
      const on = (type: StreamEvent["type"]) =>
        src.addEventListener(type, (m) => {
          const e = JSON.parse((m as MessageEvent<string>).data) as StreamEvent;
          setSnap((s) => {
            switch (e.type) {
              case "state":
                return { ...s, state: e.state, control: { paused: e.state.agent.paused } };
              case "thought":
                return { ...s, thoughts: upsert(s.thoughts, e.thought, 120) };
              case "tx":
                return { ...s, txs: upsert(s.txs, e.tx, 80) };
              case "incident":
                return { ...s, incidents: upsert(s.incidents, e.incident, 20) };
              case "shadow":
                return { ...s, shadow: upsert(s.shadow, e.event, 80) };
            }
          });
        });
      on("state");
      on("thought");
      on("tx");
      on("incident");
      on("shadow");
    };
    void connect();
    // Scenario status and agent info are not streamed; refresh them gently.
    poll = setInterval(() => void refresh(), 10_000);
    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      if (poll) clearInterval(poll);
      es.current?.close();
    };
  }, [refresh]);

  const post = useCallback(
    async (path: string, body: unknown = {}): Promise<{ ok: boolean; data: unknown }> => {
      try {
        const r = await fetch(`${AGENT_URL}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        const data: unknown = await r.json().catch(() => ({}));
        void refresh();
        return { ok: r.ok, data };
      } catch {
        return { ok: false, data: { error: "agent unreachable" } };
      }
    },
    [refresh],
  );

  return { snap, conn, post };
}
