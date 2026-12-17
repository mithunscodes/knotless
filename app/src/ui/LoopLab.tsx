import { useState } from "react";
import { explain } from "../knotless/flows";
import { runLoopLab, type LabResult } from "../knotless/looplab";
import { Steps, type Step } from "../knotless/steps";
import { Card, StepList, Xlm } from "./bits";
import { useEnv } from "./env";

const REPO = "https://github.com/mithunscodes/knotless";

export function LoopLab() {
  const { chain, network, payer } = useEnv();
  const [steps, setSteps] = useState<Step[]>([]);
  const [result, setResult] = useState<LabResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    const log = new Steps(setSteps);
    try {
      const fees = await log.run("Get test XLM for network fees from friendbot", () => payer());
      setResult(await runLoopLab(chain, fees, log));
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="lab">
      <section className="hero">
        <p className="eyebrow">Loop Lab</p>
        <h1>Two wallets that vouch for each other can be spent with zero signatures.</h1>
        <p className="lead">
          Native delegation lets an account approve through another account. If that other account, in turn, approves by asking
          the first one, the host sees an approval that nobody signed. Stock code ships this way: OpenZeppelin's stellar-accounts
          0.8.0 documents the case, and CAP-89 proposes closing it at protocol level. This page builds the loop on{" "}
          {network.label.toLowerCase()}, lets a stranger drain it, then points a Knotless family at the same wallet.
        </p>
      </section>

      <div className="lab-grid">
        <Card title="The loop" className="diagram-card">
          <LoopDiagram />
          <ol className="lab-notes">
            <li>
              A stranger asks the <strong>delegating account</strong> to pay, and names the OpenZeppelin account as its delegate.
            </li>
            <li>
              The delegating account passes the request on with <code>delegate_auth</code>, checking nothing about the delegate.
            </li>
            <li>
              The <strong>OpenZeppelin account</strong> checks its <code>Delegated</code> signer by asking the delegating account to
              authorize. The delegating account is the caller, and the host counts a caller as having authorized, so it says yes.
              Nobody signed anything.
            </li>
          </ol>
          <p className="muted small">
            Knotless stops it by accepting only <em>leaf</em> wallets: code that checks its own key and never asks anyone else. It
            resolves each approving wallet's code with <code>Address::executable()</code> at every authorization, so a wallet
            upgraded or repointed (CAP-85) to other code is refused from then on.
          </p>
        </Card>

        <Card title={`Run it on ${network.label}`} testId="lab-card">
          <p className="muted">About 12 transactions, paid by a throwaway fee payer. Nothing here touches your demo family.</p>
          <button type="button" className="primary wide" onClick={run} disabled={busy} data-testid="run-lab">
            {busy ? "Running…" : result ? "Run it again" : "Run the Loop Lab"}
          </button>
          {result && (
            <div className="lab-result" data-testid="lab-result">
              <div className={result.drained ? "bad" : "ok"}>
                <p className="eyebrow">No loop guard</p>
                <p className="big">{result.drained ? "Drained" : "Not drained"}</p>
                <p className="small">
                  The stranger gained <Xlm stroops={result.stolen} /> with zero signatures (less network fees).
                </p>
              </div>
              <div className={result.refusedByKnotless === 3 && result.realApprovalWorked ? "ok" : "bad"}>
                <p className="eyebrow">Knotless</p>
                <p className="big">Refused {result.refusedByKnotless} of 3</p>
                <p className="small">{result.realApprovalWorked ? "Mom's real approval still worked." : "Mom's real approval failed."}</p>
              </div>
            </div>
          )}
          <StepList steps={steps} testId="lab-steps" />
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <p className="muted small">
            Source: <a href={`${REPO}/tree/main/loop-lab`}>loop-lab/</a> and <a href={`${REPO}/blob/main/docs/loop-hazard.md`}>docs/loop-hazard.md</a>.
          </p>
        </Card>
      </div>
    </div>
  );
}

function LoopDiagram() {
  return (
    <svg className="loop-diagram" viewBox="0 0 520 220" role="img" aria-label="The delegating account delegates to the OpenZeppelin account, which asks the delegating account to authorize, closing a loop with no signature.">
      <defs>
        <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0L10 5L0 10z" />
        </marker>
      </defs>
      <g className="node">
        <rect x="16" y="70" width="170" height="80" rx="14" />
        <text x="101" y="104" textAnchor="middle">Delegating account</text>
        <text x="101" y="126" textAnchor="middle" className="sub">no loop guard · 100 XLM</text>
      </g>
      <g className="node">
        <rect x="334" y="70" width="170" height="80" rx="14" />
        <text x="419" y="104" textAnchor="middle">OpenZeppelin account</text>
        <text x="419" y="126" textAnchor="middle" className="sub">signer: Delegated(account)</text>
      </g>
      <path className="edge" d="M186 92 C 250 40, 270 40, 334 92" markerEnd="url(#arrow)" />
      <text x="260" y="36" textAnchor="middle" className="edge-label">delegate_auth</text>
      <path className="edge loop" d="M334 128 C 270 180, 250 180, 186 128" markerEnd="url(#arrow)" />
      <text x="260" y="196" textAnchor="middle" className="edge-label">require_auth_for_args</text>
      <text x="260" y="114" textAnchor="middle" className="zero">0 signatures</text>
    </svg>
  );
}
