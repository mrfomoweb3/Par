# Par: submission text (Stellar Hacks: Full Orbit)

**Name:** Par

**One line:** An autonomous AI treasurer on Stellar that gets your stablecoins out of a depeg before most people notice, with every limit enforced by the chain, not the prompt.

**Links**
- Live app: https://par-jet.vercel.app
- Repo: https://github.com/mrfomoweb3/Par
- Demo video (2:43): https://x.com/xcessweb3/status/2137633345320386946
- Contracts and transactions: DEPLOYMENTS.md and docs/demo-transactions.md in the repo

## The problem

In March 2023, USDC traded at 87 cents over a weekend. Holders who weren't watching found out after the damage was done. A treasury of several stablecoins needs someone watching every peg, every oracle and every pool, all the time, and able to act in seconds. Handing an AI agent the keys to do that is a risk of its own.

## What Par does

- **Watches** every dollar in a passkey smart account. For each coin it reads four oracles, the coin's trading pool and its yield vault, and scores depeg risk from 0 to 100.
- **Acts by band.** GREEN: hold and keep watching. AMBER: plan a partial exit while pools still pay close to $1. RED: a reflex exit with no model call, sold in chunks inside the on-chain slippage limit.
- **Shows its work.** Every action is a real Stellar transaction, journaled on-chain with its plan hash. A counterfactual card compares Par's loss with a holder who did nothing, using live pool quotes.
- **Can't steal, even if its key is stolen.** The agent signs through OpenZeppelin smart-account context rules checked by our GuardPolicy contract. Tokens can only go to approved pools or the yield vault, proceeds only back to the account, and there are daily and slippage caps and an expiry. The owner revokes everything with one passkey signature.

## Proof from the recorded run (testnet, Dec 28)

- A passkey account was created and Par hired from the live site: 11 permission rules, one signature.
- tPYUSD depeg: AMBER at the first oracle split, then a 500 tPYUSD sale. RED at 85, then a reflex exit of the rest.
- Doing nothing would have lost **$128.94**. Par lost **$18.71**. **$110.23 avoided.**
- The agent's own key tried to send funds to an outside wallet. The ledger rejected it with `#4101 DestinationNotAllowed`. After the passkey revoke, the same attack was rejected with `#3000 ContextRuleNotFound`.

## Stellar features used

Soroban smart contracts; OpenZeppelin smart accounts with context rules and a custom policy; passkey (WebAuthn) owners via Smart Account Kit; Reflector oracle on mainnet (read-only shadow mode scores real stablecoins live); Stellar Asset Contracts for the test assets.

## Honest labels

- On testnet the stablecoins, pools and all four oracles are mocks we deployed so a depeg can be staged, and the dashboard labels them as such. The mainnet tab reads real Reflector prices and never signs.
- The AMBER planning step uses Claude or Groq when a key is set, otherwise a labelled rule-based fallback; the dashboard shows which. The RED reflex and every on-chain limit work the same either way.
- In the video, waits are sped up and labelled with the speed.

## Built with

Rust/Soroban (GuardPolicy, journal, stable pool, yield vault, mock SEP-40 oracles), TypeScript (a LangGraph agent with a Fastify API and live stream, hosted on Railway; Claude or Groq for AMBER planning), Next.js 16 (dashboard and passkey onboarding, hosted on Vercel).
