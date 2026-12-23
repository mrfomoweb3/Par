# Pinned versions

Every external library was checked against its installed source or published package before code was written against it.

## Toolchain

| Tool | Version |
|---|---|
| rustc / cargo | 1.93.1 |
| Stellar CLI | 26.1.0 |
| Node | 24.9.0 (>= 22.12 required by smart-account-kit) |
| pnpm | 10.30.1 |
| WASM target | `wasm32v1-none` |

## Rust (contracts)

| Crate | Version | Notes |
|---|---|---|
| `soroban-sdk` | **28.0.0** | Not the latest (30.1): `stellar-accounts` 0.8.0 depends on 28, so the workspace pins 28 to share one SDK. |
| `stellar-accounts` (OpenZeppelin) | **=0.8.0** | Smart account, context rules, `Policy` trait, ed25519/WebAuthn verifiers. |
| `blend-contract-sdk` | 2.25.0 | Read for the `Request` layout only (`{address, amount, request_type}`, borrow = 4). |
| `proptest` | 1.x | StableSwap property tests. |
| `ed25519-dalek` | 2.1.1 | Test-only: signs the agent's auth entries in the e2e test. |

### API differences from the build spec (verified in source)

- **The `Policy` trait in 0.8.0 has no `can_enforce`.** It is `enforce` / `install` / `uninstall`; `enforce` rejects by panicking with a typed error. `GuardPolicy` implements exactly these signatures.
- **A rule with policies does not check its signers itself.** `get_validated_context_by_id` defers to policies when any are installed, so `GuardPolicy::enforce` rejects an empty `authenticated_signers` (`NoSigner`, #4110).
- **The agent signer is `Signer::External(ed25519_verifier, pubkey)`**, signing `sha256(AuthDigestPreimage{account, signature_payload, context_rule_ids}.to_xdr())` ("preimage-v1", stellar-accounts v0.8.0).
- **Auth contexts arrive root-first.** Proven by `agent_swap_passes_and_contexts_are_root_then_transfer`: an agent `pool.swap` reaches `__check_auth` as `[swap, transfer]`, needing one rule id per context (pool rule, then token rule).
- **Through a Stellar Asset Contract the caller sees `Error(Context, InvalidAction)`** when `__check_auth` fails; the GuardPolicy code (e.g. #4101) is in the diagnostic events. The dashboard decodes it from there.
- **Rule expiry is enforced by the account** (`UnvalidatedContext`, #3002), not by the policy.

## Canonical deployments reused (testnet)

Smart Account Kit 0.11.1 recommends the stellar-accounts v0.8.0 account build
`c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1` with the existing verifiers. Contract IDs are recorded in `DEPLOYMENTS.md` once resolved.

## TypeScript

| Package | Version |
|---|---|
| `@stellar/stellar-sdk` | 17.5.0 |
| `smart-account-kit` | 0.11.1 |
| `@blend-capital/blend-sdk` | 4.0.0 |
| `@langchain/langgraph` | 1.8.2 |
| `mem0ai` | 3.3.1 |
| `@anthropic-ai/sdk` | 1.25.0 |
| `next` | 16.5.3 |
| `zod` | 4.6.7 |
| `pino` | 10.4.0 |
| `fastify` | 5.12.10 (+ `@fastify/cors` 11.4.3) |
| `pg` | 8.23.1 |
| `@langchain/core` | 1.5.7 |
| `react` / `tailwindcss` / `typescript` | 19.3.1 / 4.3.5 / ~6.0.2 |

### API notes (verified in the installed type definitions)

- **Anthropic SDK 1.25.0.** Tools are `betaZodTool` from `@anthropic-ai/sdk/helpers/beta/zod`; the loop is `client.beta.messages.toolRunner({ ..., max_iterations })`. Model `claude-opus-5-5`: thinking is always adaptive (no `thinking` param), depth via `output_config.effort` (Par uses `low` for routine AMBER calls), no forced `tool_choice`. Refusal fallbacks are on: beta `server-side-fallback-2026-07-01` with `fallbacks: "default"`. `stop_details` is a union, so `.type === "refusal"` is checked before reading `.category`.
- **LangGraph 1.8.2.** `Annotation.Root` + `StateGraph` + `addConditionalEdges`. A node may not share a name with a state key, so the routing field is `next`, not `route`.
- **mem0ai 3.3.1.** `MemoryClient.add(messages, { userId, agentId, infer })` and `search(query, { filters, topK })` → `{ results }`. Used only when `MEM0_API_KEY` is set; otherwise lessons live in Postgres (or memory).
- **stellar-sdk 17.5.** XDR objects use properties, not getters, in several places (`resultXdr`), and `simulateTransaction(tx, undefined, "enforce")` runs `__check_auth` for real; Par's precheck is that enforced simulation.

### Deviations from the build spec

- **No generated `packages/bindings`.** The contracts' surface is small, so `@par/chain` wraps `invoke`/`read` with typed `ScVal` helpers instead; every call still goes simulate (record) → sign → simulate (enforce) → submit.
- **Blend fallback.** The demo must script a bank run on demand (utilization to 99%), which needs admin control of the pool, so yield uses Par's own `yield-vault` (**testnet mock**, labelled everywhere). GuardPolicy already understands Blend's `submit` request types (supply/withdraw only, never borrow), so pointing it at Blend is a config change.
