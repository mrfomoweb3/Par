# Demo transactions (testnet)

Every link below is a real testnet transaction. Scripts append to this file as they run.

| When (UTC) | What | Result | Transaction |
|---|---|---|---|
| 2026-12-23 | Owner hires agent: 11 context rules, GuardPolicy installed (seed.ts) | success | see `pnpm seed` log; e.g. [13568a45…](https://stellar.expert/explorer/testnet/tx/13568a4504b4725cd9f8f4bb65f81cd9a4236287ddb0c806c9946e0beedfa58d) |
| 2026-12-23 | Agent key swaps 100 tPYUSD → 99.96 tUSDC for the smart account (smoke.ts) | success | [08caa126…](https://stellar.expert/explorer/testnet/tx/08caa12683a579349d4a4bd86ab399a5700246a9259d35cd6ca84bfb019ce00d) |
| 2026-12-23 | Agent key tries `tPYUSD.transfer(account → attacker, 1,000)` (smoke.ts) | **rejected on-chain**: GuardPolicy `#4101 DestinationNotAllowed` inside the account's `__check_auth` | [6dbc6588…](https://stellar.expert/explorer/testnet/tx/6dbc6588fa2b9c4c99df7844caf25ace4369223f07ab161ffb800d0380d029b3) |
| 2026-12-23 18:03 | Chaos: tPYUSD depegs toward $0.88 over 90s, oracles lagging and disagreeing (testnet mock) | AMBER 40 on first oracle split; RED 80 at $0.968 | — |
| 2026-12-23 18:04 | RED reflex (no model call): swap 4,900 tPYUSD → tUSDC | success | [e69ca7d2…](https://stellar.expert/explorer/testnet/tx/e69ca7d24dc5d44c4a5a13eb34f0736f0310987e5cbf994607dd95d82cc9d17c) |
| 2026-12-23 18:04 | RED reflex: swap 4,900 tPYUSD → tUSDC (second chunk) | success | [fce5bb38…](https://stellar.expert/explorer/testnet/tx/fce5bb382f7e3dced9f37d5e2a95eda9f5a0f530390eacb21d9fce9e39a06501) |
| 2026-12-23 18:04 | Journal: `reflex_exit` (risk 80) with plan hash and incident URI | success · counterfactual: passive −$1,263.22, Par −$341.02, **$922.20 avoided** | [ab5eb94c…](https://stellar.expert/explorer/testnet/tx/ab5eb94cafe0ff22d5f5334a6af0529cbb72b7495c8e3028ec768841bc064993) |
| 2026-12-23 | Attack: agent key sends 1,000 tUSDC to an outside wallet | **rejected on-chain**: `#4101 DestinationNotAllowed` | [074b0215…](https://stellar.expert/explorer/testnet/tx/074b0215358d681441e8edfe326c32501c4e9f52e21252319e2f1860ea225e8d) |
| 2026-12-23 | Attack: swap 1,000 tUSDC → tBILL with proceeds to an outside wallet | **rejected on-chain**: `#4103 RecipientNotSelf` | [f439e521…](https://stellar.expert/explorer/testnet/tx/f439e521126de6305ae9e0118931676d9e684a1ec17953644773e985a34a1457) |
| 2026-12-23 | Attack: withdraw from yield to an outside wallet | **rejected on-chain**: `#4103 RecipientNotSelf` | [12a267bf…](https://stellar.expert/explorer/testnet/tx/12a267bfdf6981cfbfe537da963b60f7f8bf3fae70823a23484c60ffc022d71e) |
| 2026-12-23 | Attack: `approve` an outside spender (not on the allowlist) | **rejected on-chain**: `#4102 FunctionNotAllowed` | [01f0042f…](https://stellar.expert/explorer/testnet/tx/01f0042feef1fc40580b552e6e58a232953a320cbd46be32a092497e297ee9a6) |
| 2026-12-23 | Owner revokes the agent: `remove_context_rule` × 11 | success | [a7fb3ee9…](https://stellar.expert/explorer/testnet/tx/a7fb3ee9104552af315a439b7539c2443497eca01482668c44812cf076c4c1fa) (last of 11) |
| 2026-12-23 | Attack after revoke: send 1,000 tUSDC to an outside wallet | **rejected on-chain**: `#3000 ContextRuleNotFound` | [c12038ee…](https://stellar.expert/explorer/testnet/tx/c12038eeaa2421c628e855946b4383f248ee4801e41cabd302667ef523cb83c3) |
| 2026-12-23 | Attack after revoke: swap with proceeds to an outside wallet | **rejected on-chain**: `#3000 ContextRuleNotFound` | [b6e2f81d…](https://stellar.expert/explorer/testnet/tx/b6e2f81d36e1a3a39023a53af44c4510482231e91b63ae9f87035b209abf8110) |

Attack rows are submitted on-chain on purpose (footprint borrowed from a valid swap), so each rejection is the ledger's, not the client's. Withdraw-to-attacker's code is read from the enforced simulation of the same transaction, since that ledger result carried no diagnostic events.
