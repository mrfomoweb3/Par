> **Original build plan, written before the code.** Some items were changed or cut while building. The [README](../README.md) describes what shipped; its "Claims and where to check them" table links each claim to code, tests and transactions.

# Par: Build File

> **Par keeps your dollars at par.** An autonomous AI treasurer on Stellar. It watches every dollar you hold, catches a stablecoin depeg before most humans notice, moves your money to safety on its own, and can never steal it.

**Target:** Stellar Hacks: Full Orbit (DoraHacks, SDF), deadline **Dec 29, 2026**.
**Hackathon must-haves:** public open-source repo, README, a running deployment with **contract IDs / tx hashes**, clear run instructions.

This file is the single source of truth for the build. Read it fully before writing code. Work through the phases in order. Every phase ends with tests passing and a commit.

---

## 0. Ground rules for the builder (Claude Code)

1. **Verify before you code.** For every external library below, open its current docs/source and confirm the exact API in the version you install. Don't write against an API from memory. Record every pinned version in `VERSIONS.md`.
   - OpenZeppelin Stellar Contracts (`stellar-accounts` crate, v0.8 line): `SmartAccount`, context rules, signers, `Policy` trait. Source: https://github.com/OpenZeppelin/stellar-contracts and https://docs.openzeppelin.com/stellar-contracts/accounts/policies
   - Smart Account Kit (TS): https://github.com/kalepail/smart-account-kit, and the Stellar guestbook passkey tutorial at https://developers.stellar.org/docs/build/apps/guestbook/overview
   - `soroban-sdk` / Stellar CLI: latest stable that supports the current protocol.
   - Blend: `@blend-capital/blend-sdk` (JS) and `blend-contract-sdk` (Rust). Testnet contracts: https://github.com/blend-capital/blend-utils/blob/main/testnet.contracts.json
   - SEP-40 oracle interface (`lastprice`, `price`, `prices`, `decimals`, `resolution`). Reflector, RedStone, Chainlink and Pyth on Stellar: https://developers.stellar.org/docs/data/oracles/oracle-providers
2. **Real over mock, honestly labelled.** Anything we mock on testnet must be labelled "testnet mock" in the UI and README. No fake numbers anywhere.
3. **The agent is L3 autonomous.** There's a persistent observe → reason → act loop, real tools, and memory. A human sets the goal and policy once. **No confirm buttons between agent steps.**
4. **Safety comes from the chain, not from the prompt.** The agent's powers are limited by the smart account's context rules and our policy contract. The LLM is never trusted to stay inside the limits.
5. Strict TypeScript, `cargo clippy -D warnings`, no `any`, no `unwrap()` in contracts outside tests.

---

## 1. Product summary

| | |
|---|---|
| User | Anyone holding dollars on-chain: freelancers, DAOs, small businesses, treasuries |
| Goal they set once | "Keep my money in safe dollars, earn yield, max loss 0.5%" |
| What the agent does | Watches all stablecoins and tokenized-treasury holdings 24/7, scores depeg risk, exits shaky coins, parks in safe ones, moves back to yield when calm |
| Why it can't steal | The agent signs with a delegated key that the smart account only accepts for approved contracts, approved functions and destinations that are the account itself or approved pools |
| Wow moment | Live depeg on testnet. The agent exits in seconds and loses ~$0.40 while a passive holder loses ~$1,300. Then the agent is told to drain funds, and the chain rejects it |

### 2026 Stellar features this uses (say this in the README and video)
- **Smart Account Kit + OpenZeppelin Smart Accounts (Contracts v0.8):** passkey owner, delegated agent signer, context rules, custom policy
- **Price oracles:** RedStone, Pyth, Chainlink + Reflector (SEP-40), cross-checked
- **New dollars:** USDC, PYUSD, USDT0, USDe, EURC… (mainnet shadow mode; testnet mocks)
- **Tokenized treasuries** as the safe harbour (testnet mock "T-BILL"; mainnet shadow reads real ones)
- **Blend v2.1:** yield in calm times
- **Curve-style stable pools:** exit route, plus pool imbalance as an early-warning signal
- **Stellar CLI agent commands / Raven MCP / Stellar Skills:** agent tooling and dev workflow (use where they genuinely fit; don't force it)

---

## 2. Architecture

```
┌──────────────── web (Next.js) ────────────────┐
│ passkey onboarding · policy setup · deposit    │
│ live dashboard · agent thought stream (SSE)    │
│ chaos panel (testnet) · revoke agent           │
└───────────────┬───────────────────────────────┘
                │ REST + SSE
┌───────────────▼───────────────────────────────┐
│ agent (TypeScript, LangGraph.js)               │
│ observe → score → reason → precheck → act →    │
│ reflect  (loop, ~5 s tick + event triggers)    │
│ memory: Mem0 (long-term) + Postgres (world     │
│ state, incidents, tx log)                      │
└───────┬───────────────────────┬───────────────┘
        │ @stellar/stellar-sdk  │ read-only
┌───────▼──────── testnet ──────┐ ┌──▼──── mainnet (shadow) ────┐
│ OZ Smart Account (user)       │ │ real oracles, real pools,   │
│  ├ owner: passkey (secp256r1) │ │ real Blend reserves         │
│  └ agent: ed25519 + GuardPolicy│ │ → "would have done X" log   │
│ GuardPolicy (ours)            │ └─────────────────────────────┘
│ MockOracle ×4 (SEP-40)        │
│ StablePool ×N (ours)          │
│ Blend pool (or YieldVault)    │
│ Journal (ours)                │
│ Test assets (SAC): tUSDC,     │
│  tPYUSD, tUSDe, tUSDT0, tBILL │
└───────────────────────────────┘
```

### Monorepo layout
```
par/
├── contracts/            # Rust workspace (Soroban)
│   ├── guard-policy/
│   ├── stable-pool/
│   ├── mock-oracle/
│   ├── yield-vault/      # fallback only (see §3.5)
│   └── journal/
├── packages/
│   ├── bindings/         # generated TS clients (stellar contract bindings typescript)
│   └── shared/           # types, asset registry, risk math (pure, unit-tested)
├── apps/
│   ├── agent/            # LangGraph.js service
│   └── web/              # Next.js app
├── scripts/              # deploy, seed, chaos, attack, shadow
├── infra/                # docker-compose (postgres), GitHub Actions
├── README.md  VERSIONS.md  DEPLOYMENTS.md  SECURITY.md
```
Use pnpm workspaces + turbo. Node 20+.

---

## 3. Contracts (Rust, Soroban)

### 3.1 User smart account (OpenZeppelin, not ours)
Deploy through **Smart Account Kit** with the OZ Smart Account. Configure context rules like this:

| Rule | Context type | Signers | Policies |
|---|---|---|---|
| Owner (default) | `Default` | user passkey | none |
| Agent: pool | `CallContract(stable_pool_i)` for each pool | agent ed25519 | `GuardPolicy` |
| Agent: yield | `CallContract(blend_pool)` | agent ed25519 | `GuardPolicy` |
| Agent: token | `CallContract(token_j)` for each test asset | agent ed25519 | `GuardPolicy` |
| Agent: journal | `CallContract(journal)` | agent ed25519 | none |

- Every agent rule gets a `valid_until` (default 30 days) so delegated power expires.
- Stay under the OZ limits: 15 rules per account, 15 signers and 5 policies per rule. One `GuardPolicy` contract installed on many rules is supported, with separate storage per rule. Confirm this in the version you pin.
- **Verify early (Phase 1 spike):** when the agent calls `pool.swap`, the pool pulls tokens with `token.transfer(from = account, …)`. Write a test that confirms which auth contexts reach the account's `__check_auth` (the root call plus the token-transfer sub-invocation). The token rules above exist for that sub-invocation. Adjust the rule table to what the test proves.

### 3.2 `guard-policy` (ours, the core of the project)
Implements the OZ `Policy` trait (`can_enforce` / `enforce` / `install` / `uninstall`; match the exact signatures in the pinned version). One shared contract with per-(account, rule) config.

**Config set at install (by the owner):**
```
allowed_pools: Vec<Address>
allowed_yield: Vec<Address>
allowed_assets: Vec<Address>
oracles: Vec<Address>          // SEP-40
max_slippage_bps: u32          // default 50 (0.5%)
max_daily_notional: i128       // USD, 7 decimals
min_oracle_quorum: u32         // default 3
```

**Enforcement rules (each one needs a unit test):**
1. **Destination lock.** For `token.transfer(from, to, amount)`, `to` must be an allowed pool or yield contract. Anything else gets rejected. This is what stops a drain.
2. **Function allowlist.** Pools allow only `swap`. Yield allows only deposit/withdraw (Blend: `submit` with supply/withdraw request types only, **never borrow**). Tokens allow only `transfer` (and `approve` to allowed spenders if a protocol needs it).
3. **Recipient = self.** For `swap(..., to)` and Blend `submit(from, spender, to, ...)`, every recipient address must be the smart account itself.
4. **Slippage vs oracle.** For swaps, read the median price from `oracles` (needs `min_oracle_quorum` fresh answers) and require `min_out >= amount_in × price_in/price_out × (1 − max_slippage_bps)`. If the oracles are stale or there's no quorum, the swap is **allowed only into the designated safe asset** (the escape hatch always works), and is otherwise rejected.
5. **Daily notional cap.** Sum the USD value moved per rolling 24h. Reject when over the cap.
6. **Assets allowlist.** Both swap legs must be in `allowed_assets`.
7. Emit an event on every enforce: `(account, rule_id, fn, notional, verdict)`.

Errors are a typed `#[contracterror]` enum with a stable code each (`DestinationNotAllowed`, `FunctionNotAllowed`, `RecipientNotSelf`, `SlippageExceeded`, `DailyCapExceeded`, `AssetNotAllowed`, `OracleQuorumMissing`). The dashboard maps these codes to plain-English rejection messages.

### 3.3 `stable-pool` (ours, a Curve-style 2-asset StableSwap)
- StableSwap invariant (n = 2, amplification `A`), fee in bps, LP shares.
- `add_liquidity`, `remove_liquidity`, `swap(from, token_in, token_out, amount_in, min_out, to) -> amount_out`, `get_dy`, `reserves`, `virtual_price`.
- Pools for the demo: `tUSDC/tPYUSD`, `tUSDC/tUSDe`, `tUSDC/tUSDT0`, `tUSDC/tBILL`.
- Newton's method in i128 with fixed iterations. Test convergence and invariant preservation with property tests (`proptest`).
- **Mainnet:** we don't use our pool. Shadow mode reads real Curve-on-Stellar / other DEX pool reserves (find the current contract IDs at build time) for the imbalance signal.

### 3.4 `mock-oracle` (ours, testnet only)
- A SEP-40-compliant contract: `lastprice(asset) -> Option<PriceData { price, timestamp }>`, `price(asset, ts)`, `prices(asset, records)`, `decimals`, `resolution`, `assets`, `base`.
- An admin `set_price(asset, price)` used by the seeder and the chaos script.
- Deploy **4 instances**, labelled "Pyth (mock)", "RedStone (mock)", "Chainlink (mock)" and "Reflector (mock)".
- The agent **also reads the real Reflector testnet feed** where it has a matching asset, and shows that separately as live data.

### 3.5 Yield: Blend first, vault as fallback
- **Primary (timebox: 1 day):** deploy a Blend v2 pool on testnet through the official pool factory, with our test assets as reserves and one of our SEP-40 mock oracles as the pool oracle (Blend pools take a SEP-40 oracle). Use `blend-contract-sdk` testutils to rehearse it locally first.
- **Fallback:** `yield-vault`, an ERC-4626-like vault (`deposit`, `withdraw`, a share price that grows at a configurable APR, `utilization` set by an admin to simulate a bank run). Same adapter interface in the agent. If we fall back, say so in the README.
- **Mainnet shadow:** read real Blend v2 reserve data (supply APR, utilization) through `@blend-capital/blend-sdk`.

### 3.6 `journal` (ours)
- `record(account, kind: Symbol, risk_score: u32, plan_hash: BytesN<32>, uri: String)` emits an event and stores the latest N entries per account.
- The agent writes one entry per decision. `plan_hash` is the SHA-256 of the full reasoning JSON, which is stored off-chain in Postgres and served at `uri`. This makes every decision auditable.

### 3.7 Contract test matrix (must pass in CI)
- The policy rejects: a transfer to a stranger, a swap to a non-self recipient, a Blend borrow, over-slippage, over the daily cap, a non-allowed asset, an expired rule.
- The policy allows: a valid swap, a valid Blend supply/withdraw, an escape swap into the safe asset with stale oracles.
- An end-to-end test in a sandbox `Env` with the OZ smart account, an ed25519 agent signer and our policy installed: the agent swap passes, and the agent drain fails with `DestinationNotAllowed`.

---

## 4. Agent (`apps/agent`, TypeScript + LangGraph.js)

### 4.1 Loop
A LangGraph state machine on a 5 s tick, plus event triggers (oracle update events, pool `swap` events through RPC `getEvents`).

```
observe ─► score ─► route ─┬─(GREEN)──► rebalance_for_yield? ─► precheck ─► act ─► reflect
                           ├─(AMBER)──► reason (LLM) ──────────► precheck ─► act ─► reflect
                           └─(RED)────► reflex_exit (no LLM) ──► precheck ─► act ─► reflect
                                         └─ LLM explains afterwards (async)
```

**Key design rule:** deterministic rules decide in the red zone, and the LLM decides in the grey (amber) zone. A depeg in progress never waits on an LLM call. Judges should hear this line.

### 4.2 Nodes
- **observe**: for every tracked asset, gets 4 oracle prices + timestamps, pool reserves and `get_dy` quotes for a standard size, Blend/vault utilization and APR, and the account's balances and positions. Writes to `world_state`.
- **score** (pure function in `packages/shared/risk.ts`, unit-tested). Per asset 0–100, from:
  - `peg_dev`: |median price − 1.00| in bps
  - `oracle_spread`: max − min across oracles in bps (disagreement is an early warning)
  - `pool_skew`: reserve ratio away from 50/50, and the realised price for a $10k exit
  - `velocity`: change in `peg_dev` over the last 60 s
  - `yield_stress`: Blend utilization > 95% (a bank-run signal: withdrawals may fail)
  - `staleness`: oracle age vs resolution

  Weighted sum with documented weights. Bands: GREEN < 30 ≤ AMBER < 70 ≤ RED.
- **reason** (AMBER only): Claude via function calling. Input: the scored world state, the policy, and the top-k similar past incidents from Mem0. Output: a **strict JSON plan** validated with zod:
  `{ actions: [{ type: "swap"|"withdraw"|"supply"|"hold", asset_in, asset_out, amount, max_slippage_bps }], rationale, confidence }`.
  Tools exposed: `quote_swap`, `get_oracle_prices`, `get_pool_state`, `get_yield_state`, `get_policy`, `simulate_plan`.
- **reflex_exit** (RED): withdraws the asset from yield, then swaps all of it to the safe asset (tBILL, or the healthiest stable by score), splitting into tranches if slippage would exceed the limit.
- **precheck**: builds the real transactions and **simulates them through RPC**. If the simulation shows a GuardPolicy rejection, it maps the error code, drops or shrinks that action and replans once. The agent never submits something it knows the chain will reject (except in the attack demo).
- **act**: signs the auth entries with the agent ed25519 key for the smart account context and submits. The agent's own funded G-account is the tx source and fee payer on testnet. If the project uses the OpenZeppelin Relayer through Smart Account Kit, document that. Waits for the result and stores tx hashes.
- **reflect**: writes the incident and outcome to Mem0 (what signals came before, what we did, the loss avoided) and to Postgres, then writes a journal entry on-chain.
- **recover** (GREEN for 30 min after an incident): moves back from the safe asset into yield, in steps.

### 4.3 Memory
- **Short-term:** the LangGraph state (the last N ticks).
- **Long-term:** Mem0 (`mem0ai` TS SDK). Incident summaries keyed by asset and signal pattern, used to retrieve similar episodes for `reason`.
- **World state:** Postgres tables `ticks`, `scores`, `incidents`, `plans`, `txs`, `shadow_events`.

### 4.4 Counterfactual (powers the wow number)
For every incident, it simulates a "passive holder" with the same starting allocation who does nothing, using pool exit quotes at the worst point and at the end. It stores `loss_avoided_usd`. The dashboard shows "Agent: −$0.40 · Doing nothing: −$1,312".

### 4.5 Mainnet shadow mode (`AGENT_MODE=shadow`)
- The same observe/score/reason on **mainnet**, with real oracles (Reflector, plus RedStone, Chainlink and Pyth where they're live on Stellar), real DEX pools and real Blend reserves, for real assets (USDC, EURC, PYUSD, USDT0, USDe… resolve the contract IDs at build time from official sources and list them in `DEPLOYMENTS.md`).
- **No signing, no submission.** It logs "would have done X" decisions to `shadow_events` and shows them on a "Live on mainnet (read-only)" tab.
- Run it continuously from day 3 so there's days of real history by submission.

### 4.6 Agent API
`GET /state`, `GET /incidents`, `GET /stream` (SSE: ticks, scores, thoughts, actions, verdicts), `POST /policy` (owner-signed, testnet), `POST /pause`. Auth: a session tied to the passkey account address.

---

## 5. Web app (`apps/web`, Next.js App Router)

Design: calm, minimal, dark by default. Plain numbers, no crypto noise.

1. **Onboard:** create a passkey smart account with Smart Account Kit (it funds testnet wallets through Friendbot). No seed phrase.
2. **Fund:** a "Get test dollars" faucet mints tUSDC/tPYUSD/tUSDe/tUSDT0 to the account (testnet only).
3. **Set policy:** one screen: safe asset, max loss (slippage), daily move cap, agent expiry. Clicking "Hire agent" adds the agent signer + GuardPolicy context rules, signed **once** by the owner passkey.
4. **Dashboard:**
   - an allocation donut and total value
   - a risk gauge per asset (score + the signal breakdown on hover)
   - the **agent thought stream** (live SSE: "PYUSD oracle spread 180 bps, pool skew 71/29 → AMBER → asking model…")
   - a tx feed with stellar.expert links and journal entries
   - a counterfactual card (agent vs doing nothing)
5. **Chaos panel (testnet only, clearly labelled):** "Depeg PYUSD", "Oracle outage", "Blend bank run", "Reset". These call the scripts in §6 through an admin API.
6. **Attack panel:** "Tell the agent to send everything to an attacker" runs `scripts/attack.ts`. It shows the submitted tx and the on-chain rejection with the decoded error ("Blocked by GuardPolicy: DestinationNotAllowed").
7. **Revoke:** one tap (passkey) removes the agent's context rules. After that the agent's next action fails on-chain, and the UI shows it.
8. **Mainnet shadow tab:** a read-only live feed of real stablecoin risk scores and "would have done" log.

---

## 6. Scripts

- `deploy.ts`: builds and deploys all contracts to testnet, issues the test assets (SAC), deploys the 4 mock oracles, the pools, Blend (or the vault) and the journal. Writes the IDs to `DEPLOYMENTS.md` and `.env.deployed`. Idempotent.
- `seed.ts`: sets all prices to 1.0000, adds deep liquidity to the pools and opens the Blend reserves.
- `chaos.ts depeg <asset> --to 0.88 --over 90s`: dumps the asset into its pool in steps and moves the oracles **with lag and disagreement** (one oracle leads, the others follow), so the early-warning signal is real, not scripted to the agent.
- `chaos.ts outage <oracle>`: freezes one oracle (staleness).
- `chaos.ts bankrun`: pushes Blend/vault utilization to 99%.
- `attack.ts`: as the agent key, tries `token.transfer(account → attacker)`, then a swap with `to = attacker`, then a Blend `borrow`. Each should be rejected, and each tx hash gets logged.
- `shadow.ts`: starts the agent in mainnet shadow mode.

---

## 7. Production readiness checklist

- [ ] `pnpm build && pnpm test && cargo test --workspace` all green in GitHub Actions
- [ ] Contract unit + e2e tests from §3.7. Risk math unit tests with fixtures for calm, AMBER and RED scenarios
- [ ] An agent integration test on a local network (`stellar container start` / quickstart) that runs a full depeg → exit → recover cycle headless
- [ ] Config only through env vars, validated with zod at boot. `.env.example` committed, secrets never committed
- [ ] The agent key lives only in the agent service env and is rotatable. The owner can revoke it on-chain at any time
- [ ] Structured logs (pino), every tx hash logged. Retry with backoff on RPC errors. Ledger-sequence-aware dedupe so an action never runs twice
- [ ] `SECURITY.md`: threat model (prompt injection, compromised agent key, oracle manipulation, stale data) and which layer stops each one
- [ ] docker-compose for Postgres + agent. The web deploys to Vercel and the agent to Fly/Railway
- [ ] Clear labels wherever testnet mocks are used

---

## 8. README (hackathon judges read this first)

1. One-line pitch and a 2-minute demo video link
2. The problem (March 2023: USDC fell to about $0.87 over a weekend after SVB; reaction time decided losses)
3. How it works (diagram from §2)
4. **Why the agent can't steal** (the context rules table + GuardPolicy rules)
5. **2026 Stellar features used** (list from §1)
6. **Deployments:** every testnet contract ID, plus links to the demo tx hashes: the successful exit swaps, the rejected attack txs, the journal entries
7. Run locally (5 commands max), run the demo (chaos + attack), run shadow mode
8. What's mocked on testnet and why. What's read live from mainnet
9. Limits and next steps (mainnet with real assets, more oracles, tranche routing across DEXs)

---

## 9. Demo video script (2:00)

| Time | Shot |
|---|---|
| 0:00 | "In 2023 a dollar stablecoin hit 87 cents over a weekend. Here's an agent that would have got you out." |
| 0:10 | Passkey sign-up, get test dollars, set policy, hire agent (one signature) |
| 0:30 | Dashboard calm: money in Blend earning yield, all gauges green, mainnet shadow tab live |
| 0:45 | Click **Depeg PYUSD**. One oracle moves first, the gauge goes amber, the thought stream shows the model reasoning |
| 1:00 | The pool skew spikes and it goes RED. Reflex exit: withdraw from Blend, swap to tBILL. Tx links appear |
| 1:20 | Counterfactual card: agent −$0.40 vs doing nothing −$1,312 |
| 1:30 | **Attack panel:** "send everything to attacker" gets rejected on-chain (DestinationNotAllowed), shown on stellar.expert |
| 1:45 | Revoke with one tap, and the agent is powerless. "Safety lives on-chain, not in the prompt." |
| 1:55 | Par logo + "Par keeps your dollars at par" + repo + "built on Smart Accounts, 4 oracles, Blend, Stellar 2026" |

---

## 10. Schedule (Dec 22 → Dec 29)

| Day | Deliverable |
|---|---|
| **Dec 22** | Monorepo scaffold, pinned versions, **auth-context spike (§3.1)**, mock-oracle + test assets deployed |
| **Dec 23** | `guard-policy` + full test matrix, `stable-pool` + property tests, journal |
| **Dec 24** | Blend testnet pool (timeboxed, vault fallback), deploy/seed/chaos/attack scripts working from the CLI |
| **Dec 25** | Agent loop: observe/score/reflex_exit/act/reflect working headless end-to-end. **Start mainnet shadow mode** |
| **Dec 26** | LLM `reason` node + Mem0 + precheck/replan, counterfactual, agent API + SSE |
| **Dec 27** | Web: onboarding, policy, dashboard, chaos/attack/revoke panels, shadow tab |
| **Dec 28** | Polish, CI green, README, DEPLOYMENTS, SECURITY, record demo. **Share with Stellar devs in Discord for feedback** |
| **Dec 29** | Fix feedback, review other top submissions and patch gaps, submit on DoraHacks before the deadline |

**Cut order if behind:** the vault fallback replaces Blend → drop the Mem0 retrieval (keep the Postgres log) → drop the Recover node → simplify the web to one dashboard page. **Never cut:** the GuardPolicy tests, the attack demo, the counterfactual, the shadow mode.

---

## 11. Environment variables (`.env.example`)

```
STELLAR_NETWORK=testnet
SOROBAN_RPC_URL=https://soroban-testnet.stellar.org
MAINNET_RPC_URL=            # for shadow mode, read-only
AGENT_SECRET_KEY=           # ed25519, testnet only
AGENT_MODE=live|shadow
ANTHROPIC_API_KEY=
MEM0_API_KEY=
DATABASE_URL=postgres://...
ADMIN_SECRET_KEY=           # testnet admin for mocks/chaos (never in web bundle)
NEXT_PUBLIC_AGENT_API_URL=
# contract IDs are written to .env.deployed by scripts/deploy.ts
```
