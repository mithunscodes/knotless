import type { Keypair } from "@stellar/stellar-sdk";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { feePayer } from "../knotless/store";
import { Chain } from "../stellar/chain";
import { currentNetwork, type Network } from "../stellar/network";

export interface Env {
  network: Network;
  chain: Chain;
  /** This browser's fee payer, funded on first use. */
  payer: () => Promise<Keypair>;
}

const EnvContext = createContext<Env | null>(null);

export function EnvProvider({ children }: { children: ReactNode }) {
  const env = useMemo<Env>(() => {
    const network = currentNetwork();
    const chain = new Chain(network);
    let pending: Promise<Keypair> | null = null;
    const payer = () => {
      pending ??= feePayer(chain).catch((e: unknown) => {
        pending = null;
        throw e;
      });
      return pending;
    };
    return { network, chain, payer };
  }, []);
  return <EnvContext.Provider value={env}>{children}</EnvContext.Provider>;
}

export function useEnv(): Env {
  const env = useContext(EnvContext);
  if (!env) throw new Error("useEnv outside EnvProvider");
  return env;
}
