import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Plan } from "@par/shared";
import { GroqClient, GroqError, toolParameters } from "../src/groq.js";
import { resolveProvider } from "../src/env.js";
import type { ToolDef } from "../src/reason.js";

type Body = { model: string; messages: { role: string; content?: string; tool_call_id?: string; name?: string }[]; tools?: unknown[] };

/** A fake Groq endpoint: replies in order, records every request. */
function fakeGroq(replies: (Record<string, unknown> | { status: number; body: unknown })[]) {
  const requests: { url: string; auth: string | null; body: Body }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    requests.push({ url, auth: new Headers(init.headers).get("authorization"), body: JSON.parse(String(init.body)) as Body });
    const next = replies.shift() ?? { choices: [{ message: { content: "done" } }] };
    if ("status" in next) return new Response(JSON.stringify(next.body), { status: next.status as number });
    return new Response(JSON.stringify(next), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, requests };
}

const call = (id: string, name: string, args: unknown) => ({ id, type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } });
const toolReply = (...calls: ReturnType<typeof call>[]) => ({ model: "openai/gpt-oss-120b", choices: [{ message: { content: "", tool_calls: calls }, finish_reason: "tool_calls" }] });

function sinkTools() {
  const sink: { plan: Plan | null; calls: string[] } = { plan: null, calls: [] };
  const tools: ToolDef[] = [
    { name: "get_policy", description: "limits", inputSchema: z.object({}), run: async () => (sink.calls.push("get_policy"), '{"maxSlippageBps":50}') },
    {
      name: "submit_plan",
      description: "submit",
      inputSchema: Plan,
      run: async (p) => {
        sink.calls.push("submit_plan");
        sink.plan = p as Plan;
        return "Plan received. Stop here.";
      },
    },
  ];
  return { sink, tools };
}

const goodPlan = { actions: [{ type: "swap", asset_in: "tPYUSD", asset_out: "tUSDC", amount: 500, max_slippage_bps: 50 }], rationale: "Oracles disagree by 300 bps; selling half while the pool pays 0.996.", confidence: 0.7 };

describe("Groq provider", () => {
  it("turns the plan schema into a JSON Schema object", () => {
    const js = toolParameters(Plan);
    expect(js.type).toBe("object");
    expect(Object.keys(js.properties as object)).toEqual(["actions", "rationale", "confidence"]);
    expect(js.$schema).toBeUndefined();
  });

  it("runs tools in order, returns validation errors to the model, and stops at submit_plan", async () => {
    const { fetchImpl, requests } = fakeGroq([
      toolReply(call("c1", "get_policy", {})),
      toolReply(call("c2", "submit_plan", { actions: [], rationale: "", confidence: 2 })),
      toolReply(call("c3", "submit_plan", goodPlan)),
    ]);
    const { sink, tools } = sinkTools();
    const groq = new GroqClient({ apiKey: "test-key", model: "openai/gpt-oss-120b", fetchImpl });
    const r = await groq.runTools({ system: "sys", user: "decide", tools, maxIterations: 10, stopAfter: "submit_plan" });

    expect(r.stop).toBe("submitted");
    expect(sink.calls).toEqual(["get_policy", "submit_plan"]);
    expect(sink.plan?.actions[0]?.amount).toBe(500);
    expect(requests).toHaveLength(3);
    expect(requests[0]?.url).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect(requests[0]?.auth).toBe("Bearer test-key");
    expect(requests[0]?.body.tools).toHaveLength(2);
    // The invalid submit got its validation error back, with no `name` on tool messages.
    const toolMsgs = requests[2]?.body.messages.filter((m) => m.role === "tool") ?? [];
    expect(toolMsgs.map((m) => m.tool_call_id)).toEqual(["c1", "c2"]);
    expect(toolMsgs[1]?.content).toMatch(/^error: invalid input/);
    expect(toolMsgs.every((m) => m.name === undefined)).toBe(true);
  });

  it("reports bad JSON arguments as a tool error instead of throwing", async () => {
    const { fetchImpl, requests } = fakeGroq([toolReply(call("c1", "submit_plan", "{not json")), { choices: [{ message: { content: "giving up" } }] }]);
    const { sink, tools } = sinkTools();
    const r = await new GroqClient({ apiKey: "k", model: "m", fetchImpl }).runTools({ system: "s", user: "u", tools, maxIterations: 10, stopAfter: "submit_plan" });
    expect(r.stop).toBe("no_tool_call");
    expect(sink.plan).toBeNull();
    expect(requests[1]?.body.messages.at(-1)?.content).toBe("error: arguments were not valid JSON");
  });

  it("stops after maxIterations", async () => {
    const { fetchImpl } = fakeGroq(Array.from({ length: 5 }, (_, i) => toolReply(call(`c${i}`, "get_policy", {}))));
    const { tools } = sinkTools();
    const r = await new GroqClient({ apiKey: "k", model: "m", fetchImpl }).runTools({ system: "s", user: "u", tools, maxIterations: 3, stopAfter: "submit_plan" });
    expect(r.stop).toBe("max_iterations");
  });

  it("maps HTTP errors to plain messages", async () => {
    const run = (status: number, body: unknown) =>
      new GroqClient({ apiKey: "k", model: "gone-model", fetchImpl: fakeGroq([{ status, body }]).fetchImpl }).complete("s", "u", 10);
    await expect(run(401, { error: { message: "Invalid API Key" } })).rejects.toThrow("Groq rejected the API key");
    await expect(run(429, {})).rejects.toThrow("Groq rate limit");
    await expect(run(404, { error: { code: "model_not_found" } })).rejects.toThrow("Groq model not available: gone-model");
    await expect(run(500, {})).rejects.toBeInstanceOf(GroqError);
  });

  it("picks Claude first, then Groq, then the rule-based fallback", () => {
    expect(resolveProvider({ PAR_PROVIDER: "auto", GROQ_API_KEY: "g" }, true)).toBe("claude");
    expect(resolveProvider({ PAR_PROVIDER: "auto", GROQ_API_KEY: "g" }, false)).toBe("groq");
    expect(resolveProvider({ PAR_PROVIDER: "auto", GROQ_API_KEY: undefined }, false)).toBeNull();
    expect(resolveProvider({ PAR_PROVIDER: "groq", GROQ_API_KEY: "g" }, true)).toBe("groq");
    expect(resolveProvider({ PAR_PROVIDER: "groq", GROQ_API_KEY: undefined }, true)).toBeNull();
  });
});

describe("Groq rate limits", () => {
  it("waits the time Groq asks for and retries", async () => {
    let n = 0;
    const fetchImpl = (async () => {
      n++;
      if (n === 1) return new Response(JSON.stringify({ error: { message: "Rate limit reached on tokens per minute" } }), { status: 429, headers: { "retry-after": "0" } });
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await new GroqClient({ apiKey: "k", model: "m", fetchImpl }).complete("s", "u", 10)).toBe("ok");
    expect(n).toBe(2);
  });

  it("gives up when the wait is too long, keeping Groq's message for the log", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ error: { message: "Rate limit reached on tokens per day" } }), { status: 429, headers: { "retry-after": "600" } })) as unknown as typeof fetch;
    const err = await new GroqClient({ apiKey: "k", model: "m", fetchImpl }).complete("s", "u", 10).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GroqError);
    expect((err as GroqError).message).toBe("Groq rate limit");
    expect((err as GroqError).detail).toMatch(/tokens per day/);
  });
});
