# Demo transactions (testnet)

Every link below is a real testnet transaction. Scripts append to this file as they run.

| When (UTC) | What | Result | Transaction |
|---|---|---|---|
| 2026-12-23 | Owner hires agent: 11 context rules, GuardPolicy installed (seed.ts) | success | see `pnpm seed` log; e.g. [13568a45…](https://stellar.expert/explorer/testnet/tx/13568a4504b4725cd9f8f4bb65f81cd9a4236287ddb0c806c9946e0beedfa58d) |
| 2026-12-23 | Agent key swaps 100 tPYUSD → 99.96 tUSDC for the smart account (smoke.ts) | success | [08caa126…](https://stellar.expert/explorer/testnet/tx/08caa12683a579349d4a4bd86ab399a5700246a9259d35cd6ca84bfb019ce00d) |
| 2026-12-23 | Agent key tries `tPYUSD.transfer(account → attacker, 1,000)` (smoke.ts) | **rejected on-chain**: GuardPolicy `#4101 DestinationNotAllowed` inside the account's `__check_auth` | [6dbc6588…](https://stellar.expert/explorer/testnet/tx/6dbc6588fa2b9c4c99df7844caf25ace4369223f07ab161ffb800d0380d029b3) |
