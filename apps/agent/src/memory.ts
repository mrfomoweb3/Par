/**
 * Long-term lessons the `reason` step reads before deciding. Mem0 when
 * MEM0_API_KEY is set; the store (Postgres or memory) otherwise.
 */
import { MemoryClient } from "mem0ai";
import { log } from "./log.js";
import type { Store } from "./store.js";

const AGENT_ID = "par-treasurer";

export class Lessons {
  private readonly mem0: MemoryClient | null;

  constructor(
    private readonly store: Store,
    mem0Key: string | undefined,
    private readonly userId: string,
  ) {
    this.mem0 = mem0Key ? new MemoryClient({ apiKey: mem0Key }) : null;
  }

  get backend(): "mem0" | Store["kind"] {
    return this.mem0 ? "mem0" : this.store.kind;
  }

  async remember(text: string): Promise<void> {
    await this.store.lesson(text);
    if (!this.mem0) return;
    try {
      await this.mem0.add([{ role: "assistant", content: text }], { userId: this.userId, agentId: AGENT_ID, infer: false });
    } catch (e) {
      log.warn({ err: String(e) }, "mem0 add failed; lesson kept in store");
    }
  }

  async recall(query: string, limit = 5): Promise<string[]> {
    if (this.mem0) {
      try {
        const r = await this.mem0.search(query, { filters: { user_id: this.userId }, topK: limit });
        const out = r.results.map((m) => m.memory ?? m.data?.memory ?? "").filter((s) => s.length > 0);
        if (out.length > 0) return out;
      } catch (e) {
        log.warn({ err: String(e) }, "mem0 search failed; using store");
      }
    }
    return this.store.lessons(limit);
  }
}
