# Security model

Par is an AI agent that moves money. The design assumption is that the agent
**will** eventually be wrong, prompt-injected, or have its key stolen, and the
owner's funds must still be safe. Safety comes from the chain, not from the prompt.

## Who holds what

| Party | Key | Can do |
|---|---|---|
| Owner | Passkey (WebAuthn, via Smart Account Kit). The headless demo account uses an ed25519 key standing in for one. | Everything: the account's default rule (id 0). Hire, revoke, change limits. |
| Agent | ed25519 key on the agent server | Only what its context rules allow, each guarded by `GuardPolicy` |
| Claude | No key | Proposes a plan in the AMBER zone. Never signs. |
| Testnet admin / market maker | ed25519 keys | Mock oracles, mints, pool liquidity, chaos. **Testnet only**; they have no power over user accounts. |

## What the chain enforces (GuardPolicy, `contracts/guard-policy`)

Each agent context rule targets one contract and carries the policy. On every
authorization the smart account runs `__check_auth`, which calls
`GuardPolicy::enforce` for every context the agent signs. A rejection panics,
so the whole transaction fails.

1. **Destination lock.** Token `transfer` only to an allowed pool or the yield vault. (`4101`)
2. **No unbacked transfers.** A transfer must be covered by a swap or deposit the policy approved in the same authorization. (`4109`)
3. **Function allowlist.** Pools: `swap`. Vault: `deposit` / `withdraw`. Blend: `submit` with supply/withdraw request types only (never borrow). Tokens: `transfer`. (`4102`)
4. **Recipient is self.** Every `from` / `to` is the account itself. (`4103`)
5. **Slippage versus oracles.** `min_out ≥ amount_in · p_in / p_out · (1 − max_slippage)` using the median of fresh oracle answers with a quorum. Without quorum, swaps are allowed only into the safe asset (escape hatch). (`4104`, `4107`)
6. **Daily notional cap** over a rolling 24h. Withdrawals home are uncapped. (`4105`)
7. **Asset allowlist** on both swap legs and every yield request. (`4106`)
8. **Expiry.** Each rule has `valid_until`; after it the account refuses the agent (`3002`).

Every rule has a unit test, and `contracts/guard-policy/src/test/e2e.rs` runs real
ed25519-signed auth entries through a smart account, including the drain attempt.

## Threats

| Threat | Mitigation | Evidence |
|---|---|---|
| Agent key stolen; attacker drains to their wallet | Destination lock and recipient-is-self reject it on-chain | Attack panel / `pnpm attack`: submitted transactions fail with `4101` / `4103`; hashes in `docs/demo-transactions.md` |
| Agent key stolen; attacker sells into a pool they manipulated | Slippage checked against the oracle median, not the pool; daily cap bounds the damage | Unit tests for `4104`, `4105` |
| Prompt injection makes the model propose a bad plan | The model has no key. Plans are zod-validated, simulated through the real policy, and still enforced on-chain. | `apps/agent/src/reason.ts`, `executor.ts` |
| Model unavailable or slow during a crash | RED exits are deterministic and never call the model. AMBER falls back to a labelled rule. | `apps/agent/src/reflex.ts`, `graph.ts` |
| Oracle manipulation / one bad feed | Median of fresh answers with a quorum (3 of 4); stale answers ignored | `median_price` in GuardPolicy |
| All oracles go stale while a coin collapses | Escape hatch: exits into the safe asset are still allowed | GuardPolicy rule 5 |
| Agent loops and burns funds in fees | Daily notional cap; precheck simulation before every send | |
| Owner wants out | Revoke removes the agent's rules on-chain; the key can then do nothing (`3000`/`3002`) | Dashboard "Revoke permission" |

## Known limitations

- **Testnet assets and oracles are mocks we deployed.** They are labelled as such everywhere. Mainnet shadow mode reads real feeds (Reflector) but holds no key and sends nothing.
- The yield venue on testnet is our `yield-vault` (an ERC-4626-like mock with an admin-set utilization), standing in for Blend. GuardPolicy also understands Blend's `submit`.
- The demo attack submits with a footprint borrowed from a valid swap so the transaction reaches the ledger; on a real network a stolen key could also simply be used for simulation-only probing, which costs nothing and reveals nothing beyond the public policy.
- The agent server holds the agent key. Compromise of that server is the "key stolen" row above: bounded by the policy, not by trust in the server.
- **One-signature hire uses a short-lived setup key.** Adding the agent's 11 rules takes 11 account-admin calls, so the owner's passkey signs one `Default` rule for a fresh ed25519 key generated in the browser tab, valid for ~60 ledgers (~5 minutes). That key adds the agent rules and then deletes its own rule; if the tab closes midway, the rule still expires. While it lives, that key is as powerful as the owner, so it never leaves the tab's memory and holds only Friendbot XLM. Revoke uses the same pattern.
- **Each browser holds a testnet fee key.** It deploys the account and pays fees, and is kept in localStorage. It is not a signer on the account, so leaking it costs only Friendbot XLM.
- **`POST /account` lets a web account take over the single demo agent.** The agent reads every rule id on-chain before switching, so it gains no power the account didn't grant, but anyone allowed past the demo gate can repoint it. It is gated like `/admin/*`.
- `/admin/*` (chaos, attack, revoke for the demo account) exists for the testnet demo. Set `ADMIN_TOKEN` or `DEMO_CONTROLS=0` on any shared deployment.

## Reporting

Open a private security advisory on the repository.
