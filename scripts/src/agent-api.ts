/** Tiny client for the agent's admin API (chaos, attack, revoke). The agent must be running. */
export const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:8787";

export async function post(path: string, body: unknown = {}): Promise<unknown> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (process.env.ADMIN_TOKEN) headers.authorization = `Bearer ${process.env.ADMIN_TOKEN}`;
  let res: Response;
  try {
    res = await fetch(`${AGENT_URL}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  } catch {
    throw new Error(`agent not reachable at ${AGENT_URL} — start it with: pnpm --filter @par/agent dev`);
  }
  const json: unknown = await res.json();
  if (!res.ok) throw new Error(`${res.status}: ${JSON.stringify(json)}`);
  return json;
}

/** Parses `--name value` flags. */
export function flags(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a?.startsWith("--")) out[a.slice(2)] = argv[i + 1] ?? "";
  }
  return out;
}
