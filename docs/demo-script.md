# Demo video script (2:00)

Every number on screen comes from a live testnet run, not a mock-up. Reset the market (`pnpm chaos reset`, about 2 minutes) before recording, and keep the dashboard open on `/app`.

| Time | Shot | Voice-over |
|---|---|---|
| 0:00 | Landing page | "In 2023 a dollar stablecoin hit 87 cents over a weekend. Here's an agent that would have got you out." |
| 0:10 | `/start`: name the passkey, Touch ID, account created; **Get test dollars**; set limits; **Hire agent**, one Touch ID | "No seed phrase. A passkey owns the account. Par gets a narrow permission, signed once." |
| 0:30 | `/app` calm: donut, all risk bars green, thought stream ticking; flick to the **Mainnet** tab | "It watches every dollar I hold, and on mainnet it's already scoring real stablecoins from Reflector, read-only." |
| 0:45 | Click **Depeg PYUSD**. One oracle moves first; tPYUSD goes amber; the thought stream shows the oracle split | "One oracle moves first. The others lag. That disagreement is the early warning." |
| 1:00 | The pool skews, risk goes RED; "reflex exit (no model call)"; two swap links and a journal entry appear in the feed | "Red means no deliberation. The rules exit in seconds, and every step is a real transaction." |
| 1:20 | Counterfactual card | "Doing nothing would have cost about $1,263. Par lost $341 getting out." (use the run's real numbers) |
| 1:30 | **Attack** panel: "send everything to an outside wallet". Rejected; open the stellar.expert link showing `DestinationNotAllowed` | "Now I tell the agent's own key to steal. It signs, it submits, and the account refuses." |
| 1:45 | **Revoke with passkey**, one Touch ID; status turns Revoked; run the attack again: `ContextRuleNotFound` | "One tap and the key is worthless. Safety lives on-chain, not in the prompt." |
| 1:55 | Par wordmark, repo URL | "Par keeps your dollars at par. Smart accounts, four oracles, Stellar." |

Recording notes:

- The depeg takes about 2 minutes end to end (every oracle move and pool sale is a real transaction). Cut between 0:45 and 1:00.
- Without `ANTHROPIC_API_KEY`, the AMBER step shows the labelled rule-based fallback. With a key, the thought stream shows the tools Claude called and its plan.
