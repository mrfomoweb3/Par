/** Browser-safe constants (no node imports). */
/** Canonical OpenZeppelin smart-account deployment (Smart Account Kit, v0.8.0). */
export const CANONICAL = {
  testnet: {
    accountWasmHash: "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1",
    webauthnVerifier: "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F",
    ed25519Verifier: "CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4",
    relayerUrl: "https://smart-account-relayer-proxy.sdf-ecosystem.workers.dev",
    passphrase: "Test SDF Network ; September 2015",
    rpcUrl: "https://soroban-testnet.stellar.org",
    explorer: "https://stellar.expert/explorer/testnet",
  },
  mainnet: {
    passphrase: "Public Global Stellar Network ; September 2015",
    explorer: "https://stellar.expert/explorer/public",
  },
} as const;


export function explorerTx(hash: string, network: "testnet" | "mainnet" = "testnet"): string {
  return `${network === "testnet" ? CANONICAL.testnet.explorer : CANONICAL.mainnet.explorer}/tx/${hash}`;
}

export function explorerContract(id: string, network: "testnet" | "mainnet" = "testnet"): string {
  return `${network === "testnet" ? CANONICAL.testnet.explorer : CANONICAL.mainnet.explorer}/contract/${id}`;
}
