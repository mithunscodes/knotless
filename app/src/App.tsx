import { useCallback, useEffect, useState } from "react";
import { forgetFamily, loadFamily, saveFamily, type FamilyRecord } from "./knotless/store";
import { ApprovePage } from "./ui/ApprovePage";
import { Dashboard, type UpdateRecord } from "./ui/Dashboard";
import { useEnv } from "./ui/env";
import { LoopLab } from "./ui/LoopLab";
import { Setup } from "./ui/Setup";

const REPO = "https://github.com/mithunscodes/knotless";

type Route = { page: "family" } | { page: "lab" } | { page: "approve"; request: string };
function routeOf(hash: string): Route {
  if (hash.startsWith("#/lab")) return { page: "lab" };
  if (hash.startsWith("#/approve/")) return { page: "approve", request: hash.slice("#/approve/".length) };
  return { page: "family" };
}

export function App() {
  const { network } = useEnv();
  const [route, setRoute] = useState<Route>(routeOf(location.hash));
  const [record, setRecord] = useState<FamilyRecord | null>(() => loadFamily(network.name));

  useEffect(() => {
    const onHash = () => {
      setRoute(routeOf(location.hash));
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // Another tab (say, an approval link opened here) may change the family.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key?.startsWith(`knotless:${network.name}:family`)) setRecord(loadFamily(network.name));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [network.name]);

  const update: UpdateRecord = useCallback((change) => {
    setRecord((prev) => {
      if (!prev) return prev;
      const next = change(prev);
      saveFamily(next);
      return next;
    });
  }, []);

  const forget = () => {
    forgetFamily(network.name);
    setRecord(null);
  };

  return (
    <div className="app">
      <header className="topbar">
        <a className="brand" href="#/">
          <svg viewBox="0 0 32 32" aria-hidden="true">
            <rect width="32" height="32" rx="8" />
            <path d="M8 16h16M16 8v16" />
            <circle cx="16" cy="16" r="4.2" />
          </svg>
          Knotless
        </a>
        <nav>
          <a href="#/" className={route.page === "family" ? "on" : ""}>
            Family
          </a>
          <a href="#/lab" className={route.page === "lab" ? "on" : ""}>
            Loop Lab
          </a>
          <a href={REPO} target="_blank" rel="noreferrer">
            Code
          </a>
        </nav>
        <span className={`network ${network.name}`} title={network.rpcUrl}>
          {network.label}
        </span>
      </header>

      <main>
        {route.page === "lab" ? (
          <LoopLab />
        ) : route.page === "approve" ? (
          <ApprovePage encoded={route.request} update={update} />
        ) : record ? (
          <Dashboard record={record} update={update} onForget={forget} />
        ) : (
          <Setup onCreated={setRecord} />
        )}
      </main>

      <footer className="footer">
        <p>
          A {network.label.toLowerCase()} demo: test XLM only. A throwaway fee payer and any demo keys live in this browser's
          storage; passkeys stay in your authenticator. Contracts: family account, member wallet (passkey or ed25519), both in{" "}
          <a href={REPO}>the repository</a>, Apache-2.0.
        </p>
      </footer>
    </div>
  );
}
