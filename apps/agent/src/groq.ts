/**
 * Groq as an alternative model provider for the AMBER `reason` step and the
 * post-exit explanation. Groq serves an OpenAI-compatible Chat Completions API,
 * so this is a small tool loop over fetch, with no extra dependency.
 *
 * Tool inputs are validated with the same zod schemas Claude's tool runner uses;
 * an invalid call gets the validation error back as the tool result, so the model
 * can correct itself. Nothing here holds a key to the account: every plan still
 * goes through precheck and the on-chain GuardPolicy.
 */
import { z } from "zod";
import type { ToolDef } from "./reason.js";

export const GROQ_BASE_URL = "https://api.groq.com/openai/v1";

export class GroqError extends Error {
  /** Groq's own message (for logs, not the dashboard). */
  constructor(
    message: string,
    readonly detail = "",
  ) {
    super(message);
  }
}

/** Longest wait we accept on a 429 before giving up (the whole AMBER decision has 45 s). */
const MAX_RETRY_WAIT_S = 16;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}
type Message =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

interface ChatResponse {
  model?: string;
  choices?: { message?: { content?: string | null; tool_calls?: ToolCall[] }; finish_reason?: string }[];
}

export interface GroqOptions {
  apiKey: string;
  model: string;
  timeoutMs?: number;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface ToolRunResult {
  /** "submitted" when the stop tool ran with valid input; otherwise why the loop ended. */
  stop: "submitted" | "no_tool_call" | "max_iterations";
  model: string;
  /** The model's last text, if any. */
  text: string;
}

/** JSON Schema for a tool's input, in the shape Chat Completions expects. */
export function toolParameters(schema: z.ZodType): Record<string, unknown> {
  const js = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  delete js.$schema;
  return js;
}

const short = (e: z.ZodError): string =>
  e.issues
    .slice(0, 4)
    .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
    .join("; ");

export class GroqClient {
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(private readonly opts: GroqOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.baseUrl = opts.baseUrl ?? GROQ_BASE_URL;
    this.timeoutMs = opts.timeoutMs ?? 45_000;
  }

  get model(): string {
    return this.opts.model;
  }

  private async chat(body: Record<string, unknown>, attempt = 0): Promise<ChatResponse> {
    let r: Response;
    try {
      r = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.opts.apiKey}` },
        body: JSON.stringify({ model: this.opts.model, ...body }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new GroqError(e instanceof Error && e.name === "TimeoutError" ? "Groq timed out" : "Groq unreachable");
    }
    if (!r.ok) {
      const err = await r
        .json()
        .then((j) => (j as { error?: { message?: string; code?: string } }).error ?? {})
        .catch(() => ({}) as { message?: string; code?: string });
      const detail = String(err.message ?? err.code ?? "").slice(0, 300);
      if (r.status === 401) throw new GroqError("Groq rejected the API key", detail);
      if (r.status === 429) {
        // Groq says how long to wait; retry once if that is short (free-tier TPM windows ask for ~10-16 s).
        const header = r.headers.get("retry-after");
        const wait = header === null ? NaN : Number(header);
        if (attempt < 1 && Number.isFinite(wait) && wait >= 0 && wait <= MAX_RETRY_WAIT_S) {
          await sleep(wait * 1000 + 250);
          return this.chat(body, attempt + 1);
        }
        throw new GroqError("Groq rate limit", detail);
      }
      if (r.status === 404 || /model_not_found|does not exist/i.test(`${err.code ?? ""} ${detail}`)) throw new GroqError(`Groq model not available: ${this.opts.model}`, detail);
      throw new GroqError(`Groq API error ${r.status}`, detail);
    }
    return (await r.json()) as ChatResponse;
  }

  /**
   * Runs tools until the model calls `stopAfter` with valid input, stops calling
   * tools, or uses up `maxIterations` requests. Calls are run one at a time, in order.
   */
  async runTools(o: { system: string; user: string; tools: ToolDef[]; maxIterations: number; stopAfter: string }): Promise<ToolRunResult> {
    const byName = new Map(o.tools.map((t) => [t.name, t]));
    const specs = o.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: toolParameters(t.inputSchema) } }));
    const messages: Message[] = [
      { role: "system", content: o.system },
      { role: "user", content: o.user },
    ];
    let model = this.opts.model;
    let text = "";
    for (let i = 0; i < o.maxIterations; i++) {
      const res = await this.chat({ messages, tools: specs, tool_choice: "auto", temperature: 0.2, max_completion_tokens: 2_048 });
      model = res.model ?? model;
      const msg = res.choices?.[0]?.message;
      text = msg?.content ?? "";
      const calls = msg?.tool_calls ?? [];
      if (calls.length === 0) return { stop: "no_tool_call", model, text };
      messages.push({ role: "assistant", content: text, tool_calls: calls });
      let submitted = false;
      for (const call of calls) {
        const content = await this.runOne(byName.get(call.function.name), call);
        if (call.function.name === o.stopAfter && !content.startsWith("error:")) submitted = true;
        messages.push({ role: "tool", tool_call_id: call.id, content });
      }
      if (submitted) return { stop: "submitted", model, text };
    }
    return { stop: "max_iterations", model, text };
  }

  private async runOne(t: ToolDef | undefined, call: ToolCall): Promise<string> {
    if (!t) return `error: unknown tool ${call.function.name}`;
    let args: unknown;
    try {
      args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
    } catch {
      return "error: arguments were not valid JSON";
    }
    const parsed = t.inputSchema.safeParse(args);
    if (!parsed.success) return `error: invalid input (${short(parsed.error)})`;
    try {
      return await t.run(parsed.data);
    } catch (e) {
      return `error: ${String(e instanceof Error ? e.message : e).slice(0, 300)}`;
    }
  }

  /** One plain completion, no tools. */
  async complete(system: string, user: string, maxTokens: number): Promise<string> {
    const res = await this.chat({
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      temperature: 0.2,
      max_completion_tokens: maxTokens,
    });
    return res.choices?.[0]?.message?.content ?? "";
  }
}
