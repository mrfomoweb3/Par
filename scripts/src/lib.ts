import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnvFile, repoRoot } from "@par/chain";

export const ROOT = repoRoot();
export const NET = ["--network", "testnet"];
export const DEPLOYED_FILE = resolve(ROOT, ".env.deployed");
export const SECRETS_FILE = resolve(ROOT, ".env");

export function log(...xs: unknown[]): void {
  console.log(new Date().toISOString().slice(11, 19), ...xs);
}

/** Runs the Stellar CLI and returns trimmed stdout. Throws with stderr on failure. */
export function stellar(args: string[], opts: { quiet?: boolean } = {}): string {
  try {
    const out = execFileSync("stellar", args, {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
    });
    return out.trim();
  } catch (e) {
    const err = e as { stderr?: string; stdout?: string; message: string };
    const msg = (err.stderr || err.stdout || err.message).trim();
    if (!opts.quiet) log("stellar", args.slice(0, 4).join(" "), "failed:", msg.split("\n").slice(-3).join(" | "));
    throw new Error(msg);
  }
}

/** Ensures a funded CLI identity exists; returns its G address. */
export function identity(name: string): string {
  try {
    return stellar(["keys", "address", name], { quiet: true });
  } catch {
    log(`creating + funding identity ${name}`);
    stellar(["keys", "generate", name, ...NET, "--fund"]);
    return stellar(["keys", "address", name]);
  }
}

export function secretOf(name: string): string {
  return stellar(["keys", "secret", name], { quiet: true });
}

export function readDeployed(): Record<string, string> {
  return parseEnvFile(DEPLOYED_FILE);
}

export function writeKv(path: string, kv: Record<string, string>, header: string): void {
  const lines = [header, ...Object.entries(kv).map(([k, v]) => `${k}=${v}`)];
  writeFileSync(path, lines.join("\n") + "\n");
}

export function mergeKv(path: string, kv: Record<string, string>, header: string): void {
  const cur = parseEnvFile(path);
  writeKv(path, { ...cur, ...kv }, header);
}

export function readText(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 7-decimal units. */
export const u = (x: number): string => BigInt(Math.round(x * 1e7)).toString();
