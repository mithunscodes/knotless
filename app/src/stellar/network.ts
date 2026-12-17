import { Networks } from "@stellar/stellar-sdk";

export type NetworkName = "testnet" | "local";

export interface Network {
  name: NetworkName;
  label: string;
  rpcUrl: string;
  passphrase: string;
  friendbotUrl: string;
  /** A block explorer page for a transaction, contract or account, if any. */
  explorer?: (kind: "tx" | "contract" | "account", id: string) => string;
}

const NETWORKS: Record<NetworkName, Network> = {
  testnet: {
    name: "testnet",
    label: "Testnet",
    rpcUrl: "https://soroban-testnet.stellar.org",
    passphrase: Networks.TESTNET,
    friendbotUrl: "https://friendbot.stellar.org",
    explorer: (kind, id) => `https://stellar.expert/explorer/testnet/${kind}/${id}`,
  },
  local: {
    name: "local",
    label: "Local node",
    rpcUrl: "http://localhost:8000/rpc",
    passphrase: Networks.STANDALONE,
    friendbotUrl: "http://localhost:8000/friendbot",
  },
};

/**
 * Testnet unless the page was opened with `?network=local` (the quickstart
 * node from `make node`), or the build set `VITE_NETWORK`.
 */
export function currentNetwork(): Network {
  const asked = new URLSearchParams(location.search).get("network") ?? import.meta.env.VITE_NETWORK;
  return NETWORKS[asked === "local" ? "local" : "testnet"];
}
