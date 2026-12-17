import { StrKey } from "@stellar/stellar-sdk";
import { useState } from "react";
import { castOf, explain, pay, soloLeft } from "../knotless/flows";
import type { Member } from "../knotless/store";
import { Steps, type Step } from "../knotless/steps";
import { formatXlm, xlmToStroops } from "../stellar/chain";
import { Card, Segmented, StepList } from "./bits";
import type { PanelProps } from "./Dashboard";
import { useEnv } from "./env";

const CUSTOM = "custom";

export function PayPanel({ record, view, busy, runFlow, addActivity }: PanelProps) {
  const { chain } = useEnv();
  const [payerName, setPayerName] = useState(record.members[0].name);
  const [payee, setPayee] = useState(record.payees[0].address);
  const [custom, setCustom] = useState("");
  const [amount, setAmount] = useState("60");
  const [extra, setExtra] = useState<string[]>([]);
  const [steps, setSteps] = useState<Step[]>([]);

  const payer = record.members.find((m) => m.name === payerName) ?? record.members[0];
  const others = record.members.filter((m) => m !== payer);
  const to = payee === CUSTOM ? custom.trim() : payee;
  const toOk = StrKey.isValidEd25519PublicKey(to) || StrKey.isValidContract(to);
  const toName = record.payees.find((p) => p.address === to)?.name ?? `${to.slice(0, 4)}…${to.slice(-4)}`;

  let stroops: bigint | null = null;
  try {
    stroops = xlmToStroops(amount);
    if (stroops <= 0n) stroops = null;
  } catch {
    stroops = null;
  }

  const threshold = view?.threshold ?? record.members.length;
  const left = soloLeft(view?.budget ?? null);
  const solo = stroops !== null && stroops <= left;
  // Co-approvers: whoever was picked, else the first others, up to the threshold.
  const picked = others.filter((m) => extra.includes(m.name));
  const coApprovers = solo ? [] : [...picked, ...others.filter((m) => !picked.includes(m))].slice(0, threshold - 1);
  const approvers = [payer, ...coApprovers];
  const ready = !busy && view !== null && stroops !== null && toOk;

  const run = (who: Member[]) =>
    stroops !== null &&
    runFlow(async (fees) => {
      const names = who.map((m) => m.name).join(" and ");
      const log = new Steps(setSteps);
      try {
        const sent = await pay(chain, fees, record, { to, amount: stroops, approvers: who }, log);
        addActivity({ tone: "ok", text: `${names} paid ${formatXlm(stroops)} XLM to ${toName}${who.length === 1 ? " (solo)" : ""}`, tx: sent.hash });
      } catch (e) {
        addActivity({ tone: "refused", text: `${names}: ${formatXlm(stroops)} XLM to ${toName} refused. ${explain(e, castOf(record))}` });
      }
    });

  return (
    <Card title="Pay someone" className="pay-card" testId="pay-card">
      <div className="field">
        <span>Who's paying?</span>
        <Segmented label="Who's paying" value={payer.name} onChange={setPayerName} options={record.members.map((m) => ({ value: m.name, label: m.name }))} disabled={busy} />
      </div>
      <label className="field">
        <span>To</span>
        <select value={payee} onChange={(e) => setPayee(e.target.value)} disabled={busy} data-testid="payee">
          {record.payees.map((p) => (
            <option key={p.address} value={p.address}>
              {p.name} ({p.address.slice(0, 4)}…{p.address.slice(-4)})
            </option>
          ))}
          <option value={CUSTOM}>Another Stellar address…</option>
        </select>
      </label>
      {payee === CUSTOM && (
        <label className="field">
          <span>Address</span>
          <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="G… or C…" spellCheck={false} disabled={busy} />
          <small className="hint">A G… account must already exist on {chain.network.label.toLowerCase()}.</small>
        </label>
      )}
      <label className="field">
        <span>Amount</span>
        <span className="input-unit">
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} disabled={busy} aria-label="Amount in XLM" data-testid="amount" />
          <span>XLM</span>
        </span>
      </label>

      {view && stroops !== null && (
        <div className={`verdict ${solo ? "solo" : "shared"}`} data-testid="verdict">
          {solo ? (
            <>
              <strong>{payer.name} can approve this alone.</strong> It fits today's allowance ({formatXlm(left)} XLM left).
            </>
          ) : (
            <>
              <strong>
                Needs {threshold} approvals: {approvers.map((m) => m.name).join(" and ")}.
              </strong>{" "}
              It's over today's allowance ({formatXlm(left)} XLM left).
              {others.length > threshold - 1 && (
                <span className="pick">
                  With:{" "}
                  {others.map((m) => (
                    <label key={m.name} className="check">
                      <input
                        type="checkbox"
                        checked={coApprovers.includes(m)}
                        disabled={busy}
                        onChange={(e) => setExtra((prev) => (e.target.checked ? [m.name, ...prev] : prev.filter((n) => n !== m.name)))}
                      />{" "}
                      {m.name}
                    </label>
                  ))}
                </span>
              )}
            </>
          )}
        </div>
      )}

      <div className="actions">
        <button type="button" className="primary" onClick={() => run(approvers)} disabled={!ready} data-testid="pay">
          {solo || stroops === null ? `Pay${stroops ? ` ${formatXlm(stroops)} XLM` : ""}` : `Pay ${formatXlm(stroops)} XLM with ${coApprovers.map((m) => m.name).join(" and ")}`}
        </button>
        {!solo && stroops !== null && (
          <button type="button" className="ghost" onClick={() => run([payer])} disabled={!ready} data-testid="pay-alone">
            Try with {payer.name} alone
          </button>
        )}
      </div>
      <StepList steps={steps} testId="pay-steps" />
    </Card>
  );
}
