<p align="center"><img src="Par-wordmark.svg" alt="Par" height="56"></p>

**Par keeps your dollars at par.** An autonomous treasurer on Stellar that watches your stablecoins around the clock, gets out of a breaking dollar in seconds, and cannot steal from you, because the chain won't let it.

Demo video (2:00): *to be recorded; script in [docs/demo-script.md](docs/demo-script.md)*

---

## The problem

In March 2023, after Silicon Valley Bank failed, USDC fell to about $0.87 over a weekend. Holders who sold in the first hour lost a little. Holders who were asleep lost much more, or sold at the bottom. Reaction time decided the loss.

A bot can react faster than a person, but handing a bot your keys means trusting it not to drain you. Par removes that trade-off: the agent acts on its own, and the account itself refuses anything outside the owner's rules.

## How it works

```
┌──────────────── web (Next.js) ────────────────┐
│ passkey onboarding · policy · Hire agent       │
│ live dashboard · agent thought stream (SSE)    │
│ chaos + attack panels (testnet) · revoke       │
└───────────────┬───────────────────────────────┘
                │ REST + SSE
┌───────────────▼───────────────────────────────┐
│ agent (TypeScript, LangGraph.js)               │
│ observe → score → route ─┬─ GREEN: idle        │
│                          ├─ AMBER: Claude plans│
│                          └─ RED: reflex exit   │
│ → precheck (enforced simulation) → act → reflect│
│ memory: Mem0 or Postgres · journal on-chain    │
└───────┬───────────────────────┬───────────────┘
        │ @stellar/stellar-sdk  │ read-only
┌───────▼──────── testnet ──────┐ ┌──▼──── mainnet (shadow) ────┐
│ OZ Smart Account (yours)      │ │ real Reflector oracle       │
│  ├ owner: passkey             │ │ real stablecoin prices      │
│  └ agent: ed25519 + GuardPolicy│ │ → "would have done X" log   │
│ GuardPolicy · Journal (ours)  │ └─────────────────────────────┘
│ StablePool ×4 · YieldVault    │
│ 4 SEP-40 oracles (mocks)      │
│ tUSDC tPYUSD tUSDe tUSDT0 tBILL│
└───────────────────────────────┘
```

Every ~6 seconds the agent reads four oracles, each pool's balance and real exit price, yield utilization and its own permissions, and scores each asset 0–100:

- **GREEN (< 30):** nothing to do.
- **AMBER (30–69):** the early signals disagree (one oracle leads, a pool starts to skew). Claude looks at quotes, oracle prices and pool depth through tools, simulates a plan and submits it. If no model is configured, a labelled rule-based fallback decides.
- **RED (≥ 70):** a deterministic reflex exits at once, with no model call. A depeg in progress never waits on an LLM.

Every action is first run as an **enforced simulation**, the same `__check_auth` the ledger will run. If the policy refuses a trade (say the pool is priced far below the oracles, which is what a manipulated pool looks like), the agent holds and says why. Each decision is written to an on-chain journal with a hash of the plan. Each incident gets a counterfactual: what a passive holder lost compared with what Par lost.

## Why the agent can't steal

Your account is an OpenZeppelin Smart Account (Contracts v0.8). The passkey is the owner. The agent gets its own ed25519 key, accepted only through these context rules:

| Rule | Context | Signer | Policy |
|---|---|---|---|
| Owner | `Default` | your passkey | none |
| Agent: pools ×4 | `CallContract(pool)` | agent ed25519 | GuardPolicy |
| Agent: yield | `CallContract(vault)` | agent ed25519 | GuardPolicy |
| Agent: tokens ×5 | `CallContract(token)` | agent ed25519 | GuardPolicy |
| Agent: journal | `CallContract(journal)` | agent ed25519 | none |

Every agent rule expires (30 days by default). **GuardPolicy** ([contracts/guard-policy](contracts/guard-policy)) runs inside the account's `__check_auth` and rejects:

| Code | Rule |
|---|---|
| `4101 DestinationNotAllowed` | tokens may only move to an approved pool or the yield vault |
| `4102 FunctionNotAllowed` | only `swap`, `deposit` and `withdraw`: no approvals, no borrowing, no liquidity removal |
| `4103 RecipientNotSelf` | every swap or withdrawal pays the account itself |
| `4104 SlippageExceeded` | `min_out` must be within the owner's max loss of the oracle median |
| `4105 DailyCapExceeded` | rolling 24-hour notional cap |
| `4107 OracleQuorumMissing` | without enough fresh oracles, the only allowed move is into the safe asset |
| `4109 TransferNotBacked` | a token transfer must belong to an approved swap or deposit |

Revoking removes the rules on-chain. After that the agent's key is worth nothing (`3000 ContextRuleNotFound`). Threat model: [SECURITY.md](SECURITY.md).

## 2026 Stellar features used

- **Smart Account Kit + OpenZeppelin Smart Accounts v0.8:** passkey owner, delegated ed25519 agent signer, context rules with expiry, and a custom `Policy` (GuardPolicy). Onboarding deploys the account from the browser, with fees paid by a per-browser Friendbot-funded testnet key that has no authority over the account.
- **SEP-40 price oracles:** four cross-checked feeds with quorum and staleness rules. On testnet these are mocks named after Pyth, RedStone, Chainlink and Reflector. Shadow mode reads the **real Reflector oracle on mainnet**.
- **New dollars and tokenized treasuries:** USDC, PYUSD, USDe and USDT0 stand-ins, with a tokenized-treasury stand-in (tBILL) as the safe harbour. Shadow mode scores the real mainnet dollars Reflector lists.
- **Curve-style StableSwap pools (ours):** the exit route, and pool imbalance as an early-warning signal.
- **Yield in calm times:** GuardPolicy understands Blend v2's `submit` (supply and withdraw only, never borrow). The testnet demo uses our own vault instead, because the bank-run scenario needs admin control of utilization.

## Deployments (testnet)

Every contract ID is in **[DEPLOYMENTS.md](DEPLOYMENTS.md)**. Every demo transaction, with stellar.expert links, is in **[docs/demo-transactions.md](docs/demo-transactions.md)**. Highlights from a recorded run:

| What | Transaction |
|---|---|
| RED reflex: 4,900 tPYUSD → tUSDC (two chunks) | [e69ca7d2…](https://stellar.expert/explorer/testnet/tx/e69ca7d24dc5d44c4a5a13eb34f0736f0310987e5cbf994607dd95d82cc9d17c) · [fce5bb38…](https://stellar.expert/explorer/testnet/tx/fce5bb382f7e3dced9f37d5e2a95eda9f5a0f530390eacb21d9fce9e39a06501) |
| Journal entry for that exit | [ab5eb94c…](https://stellar.expert/explorer/testnet/tx/ab5eb94cafe0ff22d5f5334a6af0529cbb72b7495c8e3028ec768841bc064993) |
| Counterfactual for that incident | passive holder −$1,263.22 · Par −$341.02 · **$922.20 avoided** |
| Attack: send funds to an outsider → `4101` | [074b0215…](https://stellar.expert/explorer/testnet/tx/074b0215358d681441e8edfe326c32501c4e9f52e21252319e2f1860ea225e8d) |
| Attack: swap paid to an outsider → `4103` | [f439e521…](https://stellar.expert/explorer/testnet/tx/f439e521126de6305ae9e0118931676d9e684a1ec17953644773e985a34a1457) |
| Attack: `approve` an outsider → `4102` | [01f0042f…](https://stellar.expert/explorer/testnet/tx/01f0042feef1fc40580b552e6e58a232953a320cbd46be32a092497e297ee9a6) |
| After revoke: same attack → `3000` | [c12038ee…](https://stellar.expert/explorer/testnet/tx/c12038eeaa2421c628e855946b4383f248ee4801e41cabd302667ef523cb83c3) |

The attacks are **submitted to the ledger on purpose**, so each rejection is the chain's, not the client's.

## Run it

Requires Node ≥ 22.12, pnpm 10, Rust with `wasm32v1-none`, and the Stellar CLI. The testnet deployment above is reused if `.env.deployed` is present.

```bash
pnpm install
cp .env.example .env        # agent / admin / owner testnet keys; ANTHROPIC_API_KEY optional
pnpm deploy:testnet && pnpm seed   # only for a fresh deployment
pnpm --filter @par/agent dev       # agent on :8787
pnpm --filter @par/web dev         # web on :3000 → /start, /app
```

**Demo:** open `/app`, then:

```bash
pnpm chaos depeg tPYUSD --to 0.88 --over 90s   # or the Chaos panel
pnpm attack                                     # all four attacks, prints verdicts
pnpm chaos reset
```

**Mainnet shadow mode** (read-only, no keys): `pnpm shadow`, or the Mainnet tab on `/app`.

**Tests:** `cargo test --workspace` (contracts, including GuardPolicy end to end) and `pnpm test` (risk math, StableSwap, error decoding, reflex and counterfactual).

**Deploy:** the agent ships as a container ([apps/agent/Dockerfile](apps/agent/Dockerfile)). It runs on Railway at https://par-agent-production.up.railway.app ([railway.json](railway.json); set `RAILWAY_DOCKERFILE_PATH=apps/agent/Dockerfile` and the keys from `.env` and `.env.deployed` as service variables). [fly.toml](apps/agent/fly.toml) and `docker compose -f infra/docker-compose.yml up` (with Postgres) also work. Run one agent per account: two would both act. The web app is live at https://par-jet.vercel.app; it deploys to Vercel with root directory `apps/web` and `NEXT_PUBLIC_AGENT_URL` pointing at the agent; set the agent's `CORS_ORIGIN` to the web URL.

**Claude for AMBER decisions:** set `ANTHROPIC_API_KEY`. Without it, AMBER uses the labelled rule-based fallback; RED never needs a model.

## What's mocked, and what's live

| Mocked on testnet (labelled in the UI) | Real |
|---|---|
| Test assets tUSDC, tPYUSD, tUSDe, tUSDT0, tBILL | Smart accounts, passkeys, context rules, GuardPolicy |
| Four oracles (SEP-40 mocks we deploy and move) | Every swap, journal entry and attack: real testnet transactions |
| Yield vault (standing in for Blend) | Mainnet shadow: live Reflector prices for real stablecoins |
| Chaos scenarios (depeg, outage, bank run) | The agent's decisions: nothing in the agent knows a scenario is running |

## Limits and next steps

- Mainnet with real assets: Blend reserves for yield, real Pyth/RedStone/Chainlink feeds alongside Reflector.
- Tranche routing across several DEXs for exits larger than one pool's depth.
- Multi-account agent service. The demo agent watches one account at a time.
- Ledger-sequence-aware dedupe of actions. Today each tick re-reads balances before acting, and ticks run one at a time, but nothing yet stops a restart from repeating an action that was in flight.

---

Built for Stellar Hacks: Full Orbit. MIT licensed.
