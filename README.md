<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/Par-wordmark-white.svg">
    <img src="Par-wordmark.svg" alt="Par" height="56">
  </picture>
</p>

# Par

**Keep every dollar at par.**

[![CI](https://github.com/mrfomoweb3/Par/actions/workflows/ci.yml/badge.svg)](https://github.com/mrfomoweb3/Par/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-black.svg)](LICENSE)
[![Stellar testnet](https://img.shields.io/badge/Stellar-testnet-black.svg)](DEPLOYMENTS.md)
[![Live demo](https://img.shields.io/badge/live-par--jet.vercel.app-black.svg)](https://par-jet.vercel.app)

Par is an autonomous treasurer on Stellar for people and businesses that hold stablecoins. It watches every dollar around the clock and gets out of a breaking one in seconds. Unlike a trading bot, it cannot steal from you: its limits are enforced by your smart account on-chain, and you take its permission back with one passkey signature.

## Demo

> 🎥 **[Demo video (2:43)](https://x.com/xcessweb3/status/2137633345320386946)**

**Live app:** https://par-jet.vercel.app (Stellar testnet, no wallet needed: a passkey creates your account)

![Par landing page](docs/screenshot-landing.png)

![Par dashboard: holdings, depeg risk per coin, the counterfactual card and the agent's thoughts](docs/screenshot-dashboard.png)

## Contents

- [Problem](#problem)
- [Solution](#solution)
- [How to test](#how-to-test)
- [Architecture](#architecture)
- [Flowchart](#flowchart)
- [Tech stack](#tech-stack)
- [Getting started](#getting-started)
- [Project structure](#project-structure)
- [Deployment](#deployment)
- [Usage and API](#usage-and-api)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [License](#license)
- [Acknowledgements](#acknowledgements)

## Problem

In March 2023, after Silicon Valley Bank failed, USDC fell to about $0.87 over a weekend. Holders who sold in the first hour lost a little. Holders who were asleep lost much more, or sold at the bottom. Reaction time decided the loss.

The people exposed to this:

- **Businesses and DAOs that hold operating cash in stablecoins.** A treasury split across USDC, PYUSD, USDe and USDT0 has four ways to break, and nobody watches all of them at 3 a.m.
- **Payment and remittance companies on Stellar** that hold dollar float between payouts. A depeg during settlement turns into a loss on every open transfer.
- **People who save in dollars on-chain** because their local currency is falling. They have the most to lose from a broken dollar and the least time to watch charts.

Today each of these either watches by hand, or gives a bot keys it could misuse. A bot reacts faster than a person, but handing it your keys means trusting it not to drain you.

## Solution

Par removes that trade-off. The agent acts on its own, and the account itself refuses anything outside the owner's rules.

Every ~6 seconds the agent reads four oracles, each pool's balance and real exit price, yield utilization and its own permissions, and scores each asset 0–100:

- **GREEN (< 30):** nothing to do.
- **AMBER (30–69):** the early signals disagree (one oracle leads, a pool starts to skew). A model (Claude, or Groq as an alternative) looks at quotes, oracle prices and pool depth through tools, simulates a plan and submits it. If no model is configured, a labelled rule-based fallback decides.
- **RED (≥ 70):** a deterministic reflex exits at once, with no model call. A depeg in progress never waits on an LLM.

Every action is first run as an **enforced simulation**, the same `__check_auth` the ledger will run. If the policy refuses a trade (say the pool is priced far below the oracles, which is what a manipulated pool looks like), the agent holds and says why. Each decision is written to an on-chain journal with a hash of the plan.

A natural business model is a small fee on assets watched, or a share of the loss avoided, which the counterfactual already measures per incident.

### Key features

- **Limits that live on-chain, not in a prompt.** The agent signs with its own key, and GuardPolicy checks every call inside the smart account's `__check_auth`. Even a stolen agent key can only move money between your own approved positions.
- **Passkey onboarding.** No seed phrase. The browser deploys a smart account owned by your passkey, and hiring Par takes one signature.
- **Model where it helps, reflex where it matters.** An LLM may plan the uncertain AMBER zone; RED is handled by deterministic code in seconds.
- **Measured, not claimed.** Every incident records what a passive holder would have lost, using live pool quotes, next to what Par lost.
- **Real attacks in the demo.** The dashboard tells the agent's key to steal and submits it to the ledger, so each refusal is the chain's, not the client's.
- **Mainnet shadow mode.** The same scoring runs read-only on real stablecoins priced by mainnet Reflector.
- **One-tap revoke.** Removing the rules on-chain makes the agent's key worthless.

### Why the agent can't steal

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

### Stellar features used

- **Smart Account Kit + OpenZeppelin Smart Accounts v0.8:** passkey owner, delegated ed25519 agent signer, context rules with expiry, and a custom `Policy` (GuardPolicy). Onboarding deploys the account from the browser, with fees paid by a per-browser Friendbot-funded testnet key that has no authority over the account.
- **SEP-40 price oracles:** four cross-checked feeds with quorum and staleness rules. On testnet these are mocks named after Pyth, RedStone, Chainlink and Reflector. Shadow mode reads the **real Reflector oracle on mainnet**.
- **New dollars and tokenized treasuries:** USDC, PYUSD, USDe and USDT0 stand-ins, with a tokenized-treasury stand-in (tBILL) as the safe harbour. Shadow mode scores the real mainnet dollars Reflector lists.
- **Curve-style StableSwap pools (ours):** the exit route, and pool imbalance as an early-warning signal.
- **Yield in calm times:** GuardPolicy understands Blend v2's `submit` (supply and withdraw only, never borrow). The testnet demo uses our own vault instead, because the bank-run scenario needs admin control of utilization.

## How to test

No keys, wallet or deploy needed. You need a browser that supports passkeys (Chrome, Safari or Edge, with Touch ID, Windows Hello or a phone).

### Try this on the live app

1. **Open https://par-jet.vercel.app/start and create an account.** Name a passkey and confirm on your device. Expect "Account created" and a link to your smart account within seconds.
2. **Click "Get test dollars".** Expect "Test dollars arrived": 1,000 each of tUSDC, tPYUSD, tUSDe and tUSDT0.
3. **Keep the default limits and click "Hire agent".** One passkey signature. Expect "Par is hired" after about 1–2 minutes, while 11 permission rules are added on-chain. Then click **Open your treasury**.
4. **On `/app`, click "Depeg PYUSD".** Over about 2 minutes, expect tPYUSD to turn AMBER when the oracles split, a first swap into tUSDC, then RED and a reflex exit. The **Par versus doing nothing** card shows the passive loss, Par's loss and the dollars saved (one recorded run: −$128.94 vs −$18.71, **+$110.23**).
5. **Under "Tell it to steal", click "Try it" on "Send funds to an outside wallet".** Expect "Blocked on-chain: DestinationNotAllowed (#4101)" with a link to the failed transaction on stellar.expert.
6. **Click "Revoke with passkey", then run the same attack.** Expect "Permission revoked on-chain", then "ContextRuleNotFound (#3000)".

The hosted agent watches one account at a time, so the latest hire takes it over. **Reset market** under "Stress the market" returns every coin to $1.00.

### Automated tests

```bash
pnpm install
pnpm test                 # 41 TypeScript tests: risk math, StableSwap, error decoding, reflex, counterfactual, Groq tool loop
cargo test --workspace    # 52 contract tests, 32 of them for GuardPolicy (including end to end through a real smart account)
```

Passing looks like `Tests 22 passed` (shared) and `Tests 19 passed` (agent), and `test result: ok` for every contract crate. [CI](.github/workflows/ci.yml) runs both, plus clippy and typechecks, on every push.

### More checks without keys

- **Mainnet shadow mode:** `pnpm shadow` scores real stablecoins from mainnet Reflector, read-only. The **Mainnet shadow** tab on `/app` shows the same.
- **Local web app against the hosted agent:**

  ```bash
  NEXT_PUBLIC_AGENT_URL=https://par-agent-production.up.railway.app pnpm --filter @par/web dev
  ```

  Then open http://localhost:3000.

### Check every claim

| Claim | Code | Tests | On-chain |
|---|---|---|---|
| The agent can't send tokens outside approved pools or the vault | [guard-policy/src/lib.rs](contracts/guard-policy/src/lib.rs) | `rejects_transfer_to_stranger`, `agent_drain_fails_with_destination_not_allowed` | [`4101`](https://stellar.expert/explorer/testnet/tx/074b0215358d681441e8edfe326c32501c4e9f52e21252319e2f1860ea225e8d) |
| Swaps and withdrawals must pay the account itself | same | `rejects_swap_to_non_self_recipient`, `rejects_blend_withdraw_to_stranger` | [`4103`](https://stellar.expert/explorer/testnet/tx/f439e521126de6305ae9e0118931676d9e684a1ec17953644773e985a34a1457) |
| No approvals, borrowing or liquidity removal | same | `rejects_token_approve`, `rejects_blend_borrow`, `rejects_wrong_function_on_pool` | [`4102`](https://stellar.expert/explorer/testnet/tx/01f0042feef1fc40580b552e6e58a232953a320cbd46be32a092497e297ee9a6) |
| Slippage and daily caps are enforced on-chain | same | `rejects_over_slippage`, `rejects_over_daily_cap` | — |
| One lying oracle can't move the price; stale oracles only allow escape to the safe asset | same | `median_ignores_one_lying_oracle`, `rejects_non_safe_swap_without_quorum`, `allows_escape_into_safe_asset_with_stale_oracles` | — |
| Revoking makes the agent key worthless | [packages/chain/src/hire.ts](packages/chain/src/hire.ts), [apps/web/src/lib/onboard.ts](apps/web/src/lib/onboard.ts) | — | [`3000`](https://stellar.expert/explorer/testnet/tx/c12038eeaa2421c628e855946b4383f248ee4801e41cabd302667ef523cb83c3) |
| Risk scoring from oracles, pool skew, velocity and yield stress | [packages/shared/src/risk.ts](packages/shared/src/risk.ts), [apps/agent/src/score.ts](apps/agent/src/score.ts) | `risk.test.ts`, `score.test.ts` | — |
| RED exits with no model call | [apps/agent/src/reflex.ts](apps/agent/src/reflex.ts), [apps/agent/src/graph.ts](apps/agent/src/graph.ts) | `reflex.test.ts` | [swap](https://stellar.expert/explorer/testnet/tx/f85484e3e1acff3009d70d1cf00d011c93c52b4aa10efcd729983943d8b7d601), [journal](https://stellar.expert/explorer/testnet/tx/0ae501a8d3bc25bd77394e6e7a7f96fdbd2ede43c9e2ec8128e55c6b2693bc02) |
| Counterfactual: passive loss vs Par's loss | [packages/shared/src/counterfactual.ts](packages/shared/src/counterfactual.ts), [apps/agent/src/incidents.ts](apps/agent/src/incidents.ts) | `incidents.test.ts` | shown on `/app` |
| Exits price against a real StableSwap curve | [contracts/stable-pool](contracts/stable-pool), [packages/shared/src/stableswap.ts](packages/shared/src/stableswap.ts) | 12 pool tests, `stableswap.test.ts` | the swaps above |
| Passkey onboarding from the browser, one signature to hire | [apps/web/src/lib/onboard.ts](apps/web/src/lib/onboard.ts) | — | try it on the [live app](https://par-jet.vercel.app/start) |

### What's mocked, and what's live

| Mocked on testnet (labelled in the UI) | Real |
|---|---|
| Test assets tUSDC, tPYUSD, tUSDe, tUSDT0, tBILL | Smart accounts, passkeys, context rules, GuardPolicy |
| Four oracles (SEP-40 mocks we deploy and move) | Every swap, journal entry and attack: real testnet transactions |
| Yield vault (standing in for Blend) | Mainnet shadow: live Reflector prices for real stablecoins |
| Chaos scenarios (depeg, outage, bank run) | The agent's decisions: nothing in the agent knows a scenario is running |

The **What the agent is thinking** panel names the model planning AMBER decisions (Claude, or a Groq model), or says "rule-based fallback" when none is configured. Set `ANTHROPIC_API_KEY` or `GROQ_API_KEY` to use a model. RED never needs one.

## Architecture

```mermaid
graph LR
  Owner["Owner (browser + passkey)"] -->|"WebAuthn signature"| Web["apps/web (Next.js, Vercel)"]
  Web -->|"REST + SSE"| Agent["apps/agent (LangGraph + Fastify, Railway)"]
  Web -->|"deploy, hire, revoke"| Account["OZ Smart Account"]
  Agent -->|"signed swap, deposit, journal"| Account
  Account -->|"__check_auth"| Guard["GuardPolicy"]
  Account -->|"swap"| Pools["StablePool x4"]
  Account -->|"deposit, withdraw"| Vault["YieldVault"]
  Account -->|"plan hash"| Journal["Journal"]
  Agent -->|"read prices"| Oracles["4 SEP-40 oracles (testnet mocks)"]
  Agent -.->|"AMBER plan (optional)"| Claude["Claude API or Groq"]
  Agent -.->|"read-only"| Reflector["Reflector (mainnet)"]
  Agent -->|"incidents, lessons"| Store["Postgres or in-memory, Mem0"]
```

- **Web app ([apps/web](apps/web)):** landing page, passkey onboarding (`/start`) and the live dashboard (`/app`). It deploys and administers the smart account directly from the browser through Smart Account Kit, and talks to the agent over REST and a server-sent event stream.
- **Agent ([apps/agent](apps/agent)):** a LangGraph loop (observe → score → route → reason or reflex → precheck → act → reflect) with a Fastify API. It holds only the agent key, which works solely through the account's context rules.
- **Smart account and GuardPolicy ([contracts/guard-policy](contracts/guard-policy)):** the owner's OpenZeppelin smart account. Every agent call passes GuardPolicy inside `__check_auth`, so the limits hold even if the agent is compromised.
- **Market contracts ([contracts](contracts)):** Curve-style StableSwap pools for exits, a yield vault for calm times, a journal that records each decision with a plan hash, and SEP-40 mock oracles that let the testnet demo stage a depeg.
- **Mainnet shadow:** the agent also reads real Reflector prices on mainnet and logs what it would have done, without keys.
- **Storage:** incident history in Postgres when `DATABASE_URL` is set, otherwise in memory. Long-term lessons go to Mem0 when `MEM0_API_KEY` is set.

## Flowchart

One agent tick, from reading the market to the on-chain journal:

```mermaid
flowchart TD
  A["Tick, every ~6 s"] --> B["observe: oracles, pools, vault, own permissions"]
  B --> C["score each asset 0-100"]
  C --> D{"worst band?"}
  D -->|"GREEN, paused or revoked"| E["hold, keep watching"]
  D -->|"AMBER 30-69"| F{"model configured?"}
  F -->|"yes"| G["Claude or Groq plans with tools"]
  F -->|"no"| H["rule-based fallback"]
  D -->|"RED 70+"| I["reflex exit, no model call"]
  G --> J["precheck: enforced simulation of __check_auth"]
  H --> J
  I --> J
  J --> K{"GuardPolicy allows it?"}
  K -->|"no"| L["hold and explain the error code"]
  K -->|"yes"| M["act: submit the transaction"]
  M --> N["reflect: journal on-chain, update the counterfactual"]
```

## Tech stack

| Layer | Tools |
|---|---|
| Frontend | Next.js 16.5, React 19.3, Tailwind CSS 4, lucide-react, Satoshi |
| Agent and API | TypeScript 6, LangGraph.js 1.8, Fastify 5, Zod 4, pino |
| AI | Anthropic SDK (Claude Opus 5.5 by default) or Groq (`openai/gpt-oss-120b` by default), both optional; Mem0 (optional) |
| Blockchain | Soroban (Rust, soroban-sdk 28), OpenZeppelin `stellar-accounts` 0.8, Smart Account Kit 0.11.1, `@stellar/stellar-sdk` 17, Stellar CLI 26 |
| Data | Postgres (optional), in-memory by default |
| Infra | Vercel (web), Railway (agent, Docker), Fly.io and Docker Compose configs |
| Tooling | pnpm 10 workspaces, Turborepo, Vitest 5, cargo test, clippy, GitHub Actions |

Pinned versions, and the API details checked against source: [VERSIONS.md](VERSIONS.md).

## Getting started

### Prerequisites

- Node ≥ 22.12 and pnpm 10
- Rust with the `wasm32v1-none` target, and the Stellar CLI (only to build or deploy contracts)
- Optional: an Anthropic API key (or `ant auth login`) or a Groq API key, Postgres, a Mem0 key

### Installation

```bash
git clone https://github.com/mrfomoweb3/Par.git
cd Par
pnpm install
cp .env.example .env
```

### Environment variables

`pnpm deploy:testnet` writes the testnet keys to `.env` and the contract IDs to `.env.deployed`. Both files are gitignored. Never commit them.

| Variable | What it is for | Required |
|---|---|---|
| `AGENT_MODE` | `live` (testnet) or `shadow` (mainnet, read-only) | no, default `live` |
| `AGENT_SECRET_KEY` | the agent's key; it signs only through the account's context rules | yes, for live mode |
| `OWNER_SECRET_KEY` | demo account owner for the CLI (stands in for a passkey) | for the CLI demo, revoke and rehire |
| `ADMIN_SECRET_KEY` | mock oracles, mints, vault admin (testnet only) | for chaos and the faucet |
| `MM_SECRET_KEY` | market maker for pools and chaos (testnet only) | for chaos |
| `ATTACKER_PUBLIC_KEY` | the outside wallet in the attack demo | for attacks |
| `ANTHROPIC_API_KEY` | Claude for AMBER decisions | no, rule-based fallback without a model |
| `PAR_MODEL`, `PAR_REASON_EFFORT` | Claude model and effort | no, default `claude-opus-5-5`, `low` |
| `GROQ_API_KEY` | Groq for AMBER decisions, used when no Claude credentials are set | no |
| `GROQ_MODEL` | Groq model; must support tool calling | no, default `openai/gpt-oss-120b` |
| `PAR_PROVIDER` | `auto` (Claude, else Groq), `claude` or `groq` | no, default `auto` |
| `DATABASE_URL` | Postgres for incident history | no, in-memory without it |
| `MEM0_API_KEY` | long-term lessons | no |
| `PORT`, `TICK_MS`, `LOG_LEVEL` | API port, tick interval, log level | no, defaults `8787`, `6000`, `info` |
| `CORS_ORIGIN` | web origins allowed to call the agent (comma-separated) | no, default `http://localhost:3000` |
| `ADMIN_TOKEN` | if set, `/admin/*` needs `Authorization: Bearer <token>` | no |
| `FEEDER`, `FEEDER_MS` | keep mock oracle answers fresh (they expire after 900 s) | no |
| `IDLE_AFTER_MS` | slow down when nobody is watching (`0` disables) | no, default 10 minutes |
| `MAINNET_RPC_URL`, `REFLECTOR_MAINNET` | shadow mode's RPC and Reflector contract | no, defaults set |
| `NEXT_PUBLIC_AGENT_URL` | the agent's URL, read by the web app at build time | no, default `http://localhost:8787` |

### Run locally

```bash
pnpm deploy:testnet && pnpm seed   # only for a fresh deployment of your own
pnpm --filter @par/agent dev       # agent on :8787
pnpm --filter @par/web dev         # web on :3000 → /start, /app
```

Open http://localhost:3000. Running your own agent in live mode needs your own deployment, because the agent key is part of the on-chain permissions. To use the hosted agent instead, see [More checks without keys](#more-checks-without-keys).

## Project structure

```
Par/
├── contracts/            Soroban contracts (Rust)
│   ├── guard-policy/     the policy every agent call must pass
│   ├── stable-pool/      Curve-style StableSwap exit pools
│   ├── yield-vault/      calm-time yield (stands in for Blend)
│   ├── journal/          on-chain decision log with plan hashes
│   └── mock-oracle/      SEP-40 test oracles
├── apps/
│   ├── agent/            LangGraph agent, Fastify API, SSE stream, Dockerfile
│   └── web/              Next.js landing, passkey onboarding, dashboard
├── packages/
│   ├── shared/           risk math, StableSwap math, counterfactual, error codes
│   └── chain/            Stellar RPC, contract calls, hiring and revoking rules
├── scripts/              deploy, seed, chaos scenarios, attack demo
├── infra/                Docker Compose with Postgres
└── docs/                 demo transactions, demo script, screenshots, build plan
```

## Deployment

- **Contracts (testnet):** every contract ID, with stellar.expert links, is in [DEPLOYMENTS.md](DEPLOYMENTS.md).
- **Transactions:** every demo transaction is in [docs/demo-transactions.md](docs/demo-transactions.md). The run in the demo video (Dec 28): passive −$128.94, Par −$18.71, **$110.23 avoided**.
- **Web app:** https://par-jet.vercel.app on Vercel, root directory `apps/web`, with `NEXT_PUBLIC_AGENT_URL` pointing at the agent.
- **Agent:** https://par-agent-production.up.railway.app on Railway, built from [apps/agent/Dockerfile](apps/agent/Dockerfile) via [railway.json](railway.json). Set `RAILWAY_DOCKERFILE_PATH=apps/agent/Dockerfile`, the keys from `.env` and `.env.deployed` as service variables, and `CORS_ORIGIN` to the web URL. [fly.toml](apps/agent/fly.toml) and `docker compose -f infra/docker-compose.yml up` (with Postgres) also work. Run one agent per account: two would both act.

Highlights from the Dec 23 run:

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

## Usage and API

### CLI

```bash
pnpm chaos depeg tPYUSD --to 0.88 --over 90s   # stage a depeg (testnet mocks)
pnpm chaos reset                               # pools and oracles back to $1.00
pnpm attack                                    # all four attacks, prints verdicts
pnpm shadow                                    # mainnet shadow mode, read-only
```

### Agent API

| Method and path | What it does |
|---|---|
| `GET /health` | mode, network and which features are configured |
| `GET /state` | latest snapshot: holdings, risk, thoughts, transactions, incidents |
| `GET /stream` | the same, live, as server-sent events |
| `GET /incidents` | recent incidents with their counterfactuals |
| `GET /deployment` | contract IDs and RPC details the web app needs |
| `POST /account` | watch a newly hired account (verifies its rules on-chain) |
| `POST /pause`, `POST /resume` | stop or restart acting; watching continues |
| `POST /admin/chaos/:name` | `depeg`, `outage`, `bankrun` or `reset` (testnet) |
| `POST /admin/attack/:name` | submit an attack with the agent's key (testnet) |
| `POST /admin/faucet` | mint test dollars to an account (testnet) |
| `POST /admin/revoke`, `POST /admin/rehire` | remove or restore the demo account's agent rules |

Example:

```bash
curl -s https://par-agent-production.up.railway.app/health
```

## Roadmap

- [x] GuardPolicy with typed rejections, tested end to end through a real smart account
- [x] Passkey onboarding, with one-signature hire and revoke from the browser
- [x] Risk scoring, AMBER planning with a rule-based fallback, RED reflex exits
- [x] On-chain journal and a counterfactual for every incident
- [x] Real on-chain attack demo
- [x] Mainnet shadow mode on Reflector
- [x] Hosted web app (Vercel) and agent (Railway)
- [ ] Mainnet with real assets: Blend reserves for yield, real Pyth, RedStone and Chainlink feeds alongside Reflector
- [ ] Tranche routing across several DEXs for exits larger than one pool's depth
- [ ] Multi-account agent service (the demo agent watches one account at a time)
- [ ] Ledger-sequence-aware dedupe of actions. Today each tick re-reads balances before acting, and ticks run one at a time, but nothing yet stops a restart from repeating an action that was in flight.

## Contributing

1. Fork the repo and create a branch: `git checkout -b feat/your-change`.
2. Make the change, then run `pnpm typecheck`, `pnpm test` and `cargo test --workspace`. Contracts must also pass `cargo clippy --workspace --all-targets -- -D warnings`.
3. Use conventional commit messages (`feat(agent): …`, `fix(web): …`) and open a pull request. CI must be green.

Never commit `.env` or `.env.deployed`. Report security issues as described in [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).

## Acknowledgements

- Built by [@mrfomoweb3](https://github.com/mrfomoweb3) for **Stellar Hacks: Full Orbit**, run by the Stellar Hacks team for the Stellar Development Foundation.
- [OpenZeppelin Stellar contracts](https://github.com/OpenZeppelin/stellar-contracts) (`stellar-accounts`) for smart accounts and policies, and Smart Account Kit for passkey accounts in the browser.
- [Reflector](https://reflector.network) for the mainnet oracle used in shadow mode.
- Anthropic Claude, Groq, LangGraph.js, Next.js, Fastify and the Stellar SDK.
- Hero photo from [Unsplash](https://unsplash.com/photos/g1Kr4Ozfoac). Satoshi typeface by the Indian Type Foundry ([license](apps/web/src/fonts/Satoshi-LICENSE.txt)).
