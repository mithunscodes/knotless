import { useState } from "react";
import { createFamily, explain } from "../knotless/flows";
import type { KeyKind } from "../knotless/keys";
import { saveFamily, withActivity, type FamilyRecord } from "../knotless/store";
import { Steps, type Step } from "../knotless/steps";
import { passkeysSupported } from "../passkey/webauthn";
import { STROOPS_PER_XLM, xlmToStroops } from "../stellar/chain";
import { Card, Segmented, StepList } from "./bits";
import { useEnv } from "./env";

const DEPOSIT = 500n * STROOPS_PER_XLM;

export function Setup({ onCreated }: { onCreated: (record: FamilyRecord) => void }) {
  const { chain, network, payer } = useEnv();
  const [names, setNames] = useState(["Mom", "Dad"]);
  const [threshold, setThreshold] = useState(2);
  const [allowance, setAllowance] = useState("100");
  const [cap, setCap] = useState("50");
  const [keyKind, setKeyKind] = useState<KeyKind>(passkeysSupported() ? "passkey" : "ed25519");
  const [steps, setSteps] = useState<Step[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trimmed = names.map((n) => n.trim());
  const namesOk = trimmed.every((n) => n.length > 0 && n.length <= 20) && new Set(trimmed.map((n) => n.toLowerCase())).size === trimmed.length;
  let soloLimit: bigint | null = null;
  try {
    soloLimit = xlmToStroops(allowance);
  } catch {
    soloLimit = null;
  }
  let paymentCap: bigint | null = null;
  try {
    paymentCap = xlmToStroops(cap);
  } catch {
    paymentCap = null;
  }
  const capOk = paymentCap !== null && paymentCap > 0n && soloLimit !== null && paymentCap <= soloLimit;
  const ready = namesOk && soloLimit !== null && soloLimit < DEPOSIT && capOk && !busy;

  const setName = (i: number, value: string) => setNames((prev) => prev.map((n, j) => (j === i ? value : n)));
  const setCount = (count: number) => {
    setNames((prev) => (count > prev.length ? [...prev, "Grandma"] : prev.slice(0, count)));
    setThreshold((t) => Math.min(t, count));
  };

  const start = async () => {
    if (!ready || soloLimit === null || paymentCap === null) return;
    setBusy(true);
    setError(null);
    const log = new Steps(setSteps);
    try {
      const fees = await log.run("Get test XLM for network fees from friendbot (a throwaway fee payer in this browser)", () => payer());
      const record = await createFamily(chain, fees, { names: trimmed, keyKind, threshold, soloLimit, paymentCap, deposit: DEPOSIT }, log);
      const withNote = withActivity(record, { tone: "info", text: `Family account created for ${trimmed.join(", ")}` });
      saveFamily(withNote);
      onCreated(withNote);
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="setup">
      <section className="hero">
        <p className="eyebrow">A shared account on Stellar</p>
        <h1>One family account. Everyone's own passkey. No key that can drain it.</h1>
        <p className="lead">
          Knotless holds no key of its own. Each person approves from their own passkey wallet, through Stellar's native
          delegation (Protocol 27). Anyone can make small payments alone, within a per-payment limit and a daily allowance.
          Bigger ones need two of you.
        </p>
      </section>

      <div className="setup-grid">
        <Card title={`Start a demo family on ${network.label}`} className="setup-form" testId="setup-card">
          <fieldset disabled={busy}>
            <label className="field">
              <span>How many of you?</span>
              <Segmented
                label="Number of members"
                value={String(names.length)}
                onChange={(v) => setCount(Number(v))}
                options={[
                  { value: "2", label: "Two" },
                  { value: "3", label: "Three" },
                ]}
              />
            </label>
            <div className="field">
              <span>Names</span>
              <div className="names">
                {names.map((name, i) => (
                  <input key={i} value={name} maxLength={20} onChange={(e) => setName(i, e.target.value)} aria-label={`Member ${i + 1} name`} data-testid={`name-${i}`} />
                ))}
              </div>
            </div>
            <label className="field">
              <span>Daily allowance anyone can spend alone</span>
              <span className="input-unit">
                <input inputMode="decimal" value={allowance} onChange={(e) => setAllowance(e.target.value)} aria-label="Daily allowance in XLM" data-testid="allowance" />
                <span>XLM</span>
              </span>
            </label>
            <label className="field">
              <span>Most anyone can pay alone at once</span>
              <span className="input-unit">
                <input inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value)} aria-label="Per-payment limit in XLM" data-testid="payment-cap" />
                <span>XLM</span>
              </span>
              <small className="hint">So one tap can't spend the whole day's allowance. Bigger payments need a second approval.</small>
            </label>
            {names.length > 2 && (
              <label className="field">
                <span>Approvals needed above it</span>
                <Segmented
                  label="Approvals needed"
                  value={String(threshold)}
                  onChange={(v) => setThreshold(Number(v))}
                  options={[2, 3].filter((n) => n <= names.length).map((n) => ({ value: String(n), label: `${n} of ${names.length}` }))}
                />
              </label>
            )}
            <div className="field">
              <span>How each person signs</span>
              <Segmented
                label="Signer type"
                value={keyKind}
                onChange={setKeyKind}
                options={[
                  { value: "passkey", label: "Passkeys" },
                  { value: "ed25519", label: "Demo keys" },
                ]}
              />
              <small className="hint">
                {keyKind === "passkey"
                  ? "Your browser creates one passkey per person (Face ID, fingerprint, Windows Hello, or a phone). Each approval is checked on chain with secp256r1."
                  : "No prompts: ed25519 keys kept in this browser's storage. Fine for a quick look; passkeys are the real thing."}
              </small>
            </div>
          </fieldset>
          <button type="button" className="primary wide" onClick={start} disabled={!ready} data-testid="create-family">
            {busy ? "Setting up…" : `Start the family with ${500} test XLM`}
          </button>
          {!namesOk && <p className="form-error">Give everyone a different name (20 characters at most).</p>}
          {soloLimit !== null && soloLimit >= DEPOSIT && <p className="form-error">Keep the allowance below the 500 XLM deposit.</p>}
          {soloLimit !== null && !capOk && <p className="form-error">Keep the per-payment limit above zero and no more than the daily allowance.</p>}
          <StepList steps={steps} testId="setup-steps" />
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
        </Card>

        <div className="explain">
          <div className="explain-item">
            <h3>Your own wallet</h3>
            <p>Each person gets a smart wallet unlocked by their passkey. A new phone is a change inside that wallet. The family account never notices.</p>
          </div>
          <div className="explain-item">
            <h3>Rules on chain</h3>
            <p>
              The family contract checks every approval: who approved, what for, how big the payment is, and how much of today's
              allowance is left. Rule changes always need the full threshold.
            </p>
          </div>
          <div className="explain-item">
            <h3>Loop guard</h3>
            <p>
              Two delegating wallets can approve each other with no signature at all. Knotless checks each approving wallet's code
              at every authorization. <a href="#/lab">See the Loop Lab</a>.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
