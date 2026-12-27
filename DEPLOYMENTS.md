# Deployments

Network: **Stellar testnet** (protocol 30). Regenerate with `pnpm deploy`.

## Live

- Web app: https://par-jet.vercel.app (`/app` dashboard, `/start` onboarding).
- API: https://par-agent-production.up.railway.app (`/health`, `/state`, `/stream`, `/deployment`). Testnet only; history is in memory and resets on redeploy.

## Par contracts (ours)

| Contract | ID | Note |
|---|---|---|
| GuardPolicy | [`CDR3SVJ6OJRRJWQYOOHAHDY2ILM2AYKYF6V2RX6J6XY4BVRKKXI6TB73`](https://stellar.expert/explorer/testnet/contract/CDR3SVJ6OJRRJWQYOOHAHDY2ILM2AYKYF6V2RX6J6XY4BVRKKXI6TB73) | the agent's on-chain limits |
| Journal | [`CDUAZQ5XBK2BR76AACXWN3VYJ22UXCQQ3KXJ75Z4T6ZOOCLH3U7FPJVP`](https://stellar.expert/explorer/testnet/contract/CDUAZQ5XBK2BR76AACXWN3VYJ22UXCQQ3KXJ75Z4T6ZOOCLH3U7FPJVP) | one entry per agent decision |
| Yield vault | [`CDK27UWN67Y54BI7J2H4Z4BIG6ERKELQ56B6365MNWVNPDGUOWZ7JKIC`](https://stellar.expert/explorer/testnet/contract/CDK27UWN67Y54BI7J2H4Z4BIG6ERKELQ56B6365MNWVNPDGUOWZ7JKIC) | **testnet mock** (Blend fallback) |
| StablePool tUSDC/tPYUSD | [`CCSVPXYXVDLSPZOKPQUFE6CXJWZURFXGG5JRC3P2N57XPO2AW4Z26HZF`](https://stellar.expert/explorer/testnet/contract/CCSVPXYXVDLSPZOKPQUFE6CXJWZURFXGG5JRC3P2N57XPO2AW4Z26HZF) | StableSwap, A=200, fee 4 bps |
| StablePool tUSDC/tUSDe | [`CAOROSHRC6OTVPMN5OFLLQTP7SNQ4ZQWXN7ZKXKG4SYWG7ZUT5GICV35`](https://stellar.expert/explorer/testnet/contract/CAOROSHRC6OTVPMN5OFLLQTP7SNQ4ZQWXN7ZKXKG4SYWG7ZUT5GICV35) | StableSwap, A=200, fee 4 bps |
| StablePool tUSDC/tUSDT0 | [`CCYOB2U7LU4OSKKBRAY4FVDIL5KC74GLTFDR4KB7QANGAGGFNLFL6K6Q`](https://stellar.expert/explorer/testnet/contract/CCYOB2U7LU4OSKKBRAY4FVDIL5KC74GLTFDR4KB7QANGAGGFNLFL6K6Q) | StableSwap, A=200, fee 4 bps |
| StablePool tUSDC/tBILL | [`CA4RUIUYFRRK5PUBVKRXMQAOSWOBVD5VS5ZSY7ZYFEH5DD4WDO5LNI2S`](https://stellar.expert/explorer/testnet/contract/CA4RUIUYFRRK5PUBVKRXMQAOSWOBVD5VS5ZSY7ZYFEH5DD4WDO5LNI2S) | StableSwap, A=200, fee 4 bps |
| Pyth (mock) | [`CAJNYUX2VFUQPN3IRZHPP3MASV5TWU36BBW2V4KRHT7TOKW7M4UFLCZ4`](https://stellar.expert/explorer/testnet/contract/CAJNYUX2VFUQPN3IRZHPP3MASV5TWU36BBW2V4KRHT7TOKW7M4UFLCZ4) | **testnet mock** SEP-40 |
| RedStone (mock) | [`CAJ6LFA7FBECDD4SPACLL5YTF3KHHHXVJEEQV5FQ4NPZZ3OZ62FK7XC4`](https://stellar.expert/explorer/testnet/contract/CAJ6LFA7FBECDD4SPACLL5YTF3KHHHXVJEEQV5FQ4NPZZ3OZ62FK7XC4) | **testnet mock** SEP-40 |
| Chainlink (mock) | [`CDBTC2QHNWWDCZFZBZKDKQVCYDGITXYMDLAY4ECOAYNWG7HFSHS4D3RV`](https://stellar.expert/explorer/testnet/contract/CDBTC2QHNWWDCZFZBZKDKQVCYDGITXYMDLAY4ECOAYNWG7HFSHS4D3RV) | **testnet mock** SEP-40 |
| Reflector (mock) | [`CB75QLYOWHOXLRD5PBW6FBD2WOQC6X53SVREDYBJKNE46ZYTEPYBPWO6`](https://stellar.expert/explorer/testnet/contract/CB75QLYOWHOXLRD5PBW6FBD2WOQC6X53SVREDYBJKNE46ZYTEPYBPWO6) | **testnet mock** SEP-40 |

## Test assets (Stellar Asset Contracts, **testnet mocks**)

| Asset | ID | Stands in for |
|---|---|---|
| tUSDC | [`CBS3O3TGLHML5H644SN7RPG3AVQOALSUSI6I6VQBKRUXQZRFZG7IDEAO`](https://stellar.expert/explorer/testnet/contract/CBS3O3TGLHML5H644SN7RPG3AVQOALSUSI6I6VQBKRUXQZRFZG7IDEAO) | USDC |
| tPYUSD | [`CC5FOZSSVQNQ4FAJWM66UVX4QHPRIMYVJIAWR7JQEFZQHJSF3UQAWNWY`](https://stellar.expert/explorer/testnet/contract/CC5FOZSSVQNQ4FAJWM66UVX4QHPRIMYVJIAWR7JQEFZQHJSF3UQAWNWY) | PYUSD |
| tUSDe | [`CBMEN3LNCGLMMP2T6Q4Q7PRQKYPCIFIUMTVCYFTUD5J45PV74SDCVSPF`](https://stellar.expert/explorer/testnet/contract/CBMEN3LNCGLMMP2T6Q4Q7PRQKYPCIFIUMTVCYFTUD5J45PV74SDCVSPF) | USDe |
| tUSDT0 | [`CD6IXGWXUESVT4VZOYHV2Z5EX7P5ZOF5WUPQB5U7FRVS3UP6M6SOSIQ3`](https://stellar.expert/explorer/testnet/contract/CD6IXGWXUESVT4VZOYHV2Z5EX7P5ZOF5WUPQB5U7FRVS3UP6M6SOSIQ3) | USDT0 |
| tBILL | [`CCMT5FHCRCC765PRRVXTVXHVRDCTOKZ5E4YZCZFQF4HRFLXSUUO2RO6V`](https://stellar.expert/explorer/testnet/contract/CCMT5FHCRCC765PRRVXTVXHVRDCTOKZ5E4YZCZFQF4HRFLXSUUO2RO6V) | tokenized treasuries |

## OpenZeppelin smart accounts (canonical, via Smart Account Kit)

| Component | ID |
|---|---|
| Account WASM (stellar-accounts v0.8.0) | `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1` |
| Ed25519 verifier | [`CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4`](https://stellar.expert/explorer/testnet/contract/CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4) |
| WebAuthn verifier | [`CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F`](https://stellar.expert/explorer/testnet/contract/CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F) |
| Headless demo account | [`CBBWUSLSDOIRXHGMT7QFFUCGUQRHHYXKSZRF5YSJWOEHNU5QBH7WAL2S`](https://stellar.expert/explorer/testnet/contract/CBBWUSLSDOIRXHGMT7QFFUCGUQRHHYXKSZRF5YSJWOEHNU5QBH7WAL2S) | owner key stands in for a passkey (CLI demo only) |

## Mainnet (read-only shadow mode)

| Component | ID | Note |
|---|---|---|
| Reflector oracle (Stellar assets) | [`CALI2BYU2JE6WVRUFYTS6MSBNEHGJ35P4AVCZYF3B6QOE3QKOB2PLE6M`](https://stellar.expert/explorer/public/contract/CALI2BYU2JE6WVRUFYTS6MSBNEHGJ35P4AVCZYF3B6QOE3QKOB2PLE6M) | SEP-40, 14 decimals, 300 s resolution, base = USDC. Verified on-chain (`decimals`, `base`, `assets`). Read every 60 s; nothing is ever sent to mainnet. |
| RPC | `https://mainnet.sorobanrpc.com` | |

## Keys (public)

| Role | Address |
|---|---|
| Admin (mocks, chaos) | `GB5W5CBSNQLVIHAFMHR3RM3UDRX4XUAYWTBBCMBDFQHO4GM677KPAUVB` |
| Agent (fee payer + ed25519 signer) | `GAJZDXVLZTC647CGIC6XFG4CWMWZRS2X3FNMGZEQWKG33MML7ZOR4GDZ` |

## Demo transactions

See [docs/demo-transactions.md](docs/demo-transactions.md) (written by the scripts as they run).
