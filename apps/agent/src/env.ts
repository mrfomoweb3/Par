/**
 * Environment, validated once at boot. Secrets come from the repo's `.env`
 * (written by scripts/deploy.ts); process.env wins.
 */
import { resolve } from "node:path";
import { z } from "zod";
import { parseEnvFile, repoRoot } from "@par/chain";

const bool = z
  .enum(["0", "1", "true", "false"])
  .transform((v) => v === "1" || v === "true");

export const EnvSchema = z.object({
  AGENT_MODE: z.enum(["live", "shadow"]).default("live"),
  PORT: z.coerce.number().int().positive().default(8787),
  /** Milliseconds between ticks. */
  TICK_MS: z.coerce.number().int().min(1_000).default(6_000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  /** Optional: Postgres for ticks, scores, incidents, plans, txs, shadow events. */
  DATABASE_URL: z.string().url().optional(),
  /** Optional: Mem0 platform key for long-term lessons. */
  MEM0_API_KEY: z.string().min(1).optional(),
  /** Claude model for the AMBER `reason` step and post-exit explanations. */
  PAR_MODEL: z.string().default("claude-opus-5-5"),
  /** Which model provider plans AMBER: auto = Claude if credentials exist, else Groq if GROQ_API_KEY is set. */
  PAR_PROVIDER: z.enum(["auto", "claude", "groq"]).default("auto"),
  /** Optional: Groq API key, an alternative to Claude for AMBER and explanations. */
  GROQ_API_KEY: z.string().min(1).optional(),
  /** Groq model (must support tool calling). */
  GROQ_MODEL: z.string().default("openai/gpt-oss-120b"),
  /** Effort for the AMBER decision (latency-sensitive). */
  PAR_REASON_EFFORT: z.enum(["low", "medium", "high"]).default("low"),
  /** Agent's ed25519 key (signs for the smart account via its context rules). */
  AGENT_SECRET_KEY: z.string().startsWith("S").optional(),
  /** Testnet market controls: feeder, chaos, demo attack. Never used on mainnet. */
  ADMIN_SECRET_KEY: z.string().startsWith("S").optional(),
  MM_SECRET_KEY: z.string().startsWith("S").optional(),
  OWNER_SECRET_KEY: z.string().startsWith("S").optional(),
  ATTACKER_PUBLIC_KEY: z.string().startsWith("G").optional(),
  /** Enables /admin/* (chaos, attack, reset) on testnet. */
  DEMO_CONTROLS: bool.default(true),
  /** Bearer token for /admin/* when set. */
  ADMIN_TOKEN: z.string().min(16).optional(),
  /** Testnet mock price feeder keeps oracle answers fresh (they expire after 900s). */
  FEEDER: bool.default(true),
  FEEDER_MS: z.coerce.number().int().min(10_000).default(240_000),
  /** Idle mode: after this long with no visitor and no open dashboard, slow down. 0 disables. */
  IDLE_AFTER_MS: z.coerce.number().int().min(0).default(600_000),
  /** Tick interval while idle: still watching, just less often. */
  IDLE_TICK_MS: z.coerce.number().int().min(1_000).default(60_000),
  /** Feeder interval while idle; must stay under the oracles' 900s expiry. */
  IDLE_FEEDER_MS: z.coerce.number().int().min(10_000).max(850_000).default(780_000),
  /** Mainnet shadow read interval while idle. */
  IDLE_SHADOW_MS: z.coerce.number().int().min(60_000).default(900_000),
  /** Mainnet RPC for shadow mode. */
  MAINNET_RPC_URL: z.string().url().default("https://mainnet.sorobanrpc.com"),
  /** Mainnet Reflector oracle (shadow mode, read-only). */
  REFLECTOR_MAINNET: z.string().regex(/^C[A-Z2-7]{55}$/).optional(),
  CORS_ORIGIN: z.string().default("http://localhost:3000"),
});
export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(): Env {
  const file = parseEnvFile(resolve(repoRoot(), ".env"));
  const merged: Record<string, string | undefined> = { ...file };
  for (const k of Object.keys(EnvSchema.shape)) {
    const v = process.env[k];
    if (v !== undefined && v !== "") merged[k] = v;
  }
  for (const k of Object.keys(merged)) if (merged[k] === "") delete merged[k];
  return EnvSchema.parse(merged);
}

/** True when Claude credentials are available (API key, token, or an `ant` profile). */
export function hasClaudeCredentials(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE);
}

/** The provider that plans AMBER decisions, or null for the labelled rule-based fallback. */
export function resolveProvider(env: Pick<Env, "PAR_PROVIDER" | "GROQ_API_KEY">, claudeCreds = hasClaudeCredentials()): "claude" | "groq" | null {
  const groq = Boolean(env.GROQ_API_KEY);
  if (env.PAR_PROVIDER === "claude") return claudeCreds ? "claude" : null;
  if (env.PAR_PROVIDER === "groq") return groq ? "groq" : null;
  return claudeCreds ? "claude" : groq ? "groq" : null;
}
