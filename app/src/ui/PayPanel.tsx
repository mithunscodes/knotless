import { StrKey } from "@stellar/stellar-sdk";
import { useEffect, useMemo, useState } from "react";
import { castOf, explain, pay, soloCheck, type Budget, type SoloCheck } from "../knotless/flows";
import { requestUrl, requestUsed, startPaymentRequest, type StartedRequest } from "../knotless/requests";
import type { Member } from "../knotless/store";
import { Steps, type Step } from "../knotless/steps";
import { formatXlm, formatXlmShort, xlmToStroops } from "../stellar/chain";
import { Card, CopyButton, ledgersLeft, QrCode, Segmented, StepList, timeLeft } from "./bits";
import type { PanelProps } from "./Dashboard";
import { useEnv } from "./env";

const CUSTOM = "custom";

export function PayPanel({ record, view, busy, runFlow, addActivity, refresh }: PanelProps) {
  const { chain } = useEnv();
  const [payerName, setPayerName] = useState(record.members[0].name);
  const [payee, setPayee] = useState(record.payees[0].address);
  const [custom, setCustom] = useState("");
  const [amount, setAmount] = useState("30");
  const [extra, setExtra] = useState<string[]>([]);
  const [steps, setSteps] = useState<Step[]>([]);
  const [request, setRequest] = useState<StartedRequest | null>(null);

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
  const budget = view?.budget ?? null;
  const check = soloCheck(budget, stroops ?? 0n);
  const { left } = check;
  const solo = stroops !== null && check.solo;
  const cap = budget?.perPayment ?? null;
  const why = stroops === null ? "" : whyShared(check, budget, payer.name, others.length ? others.map((m) => m.name).join(" or ") : "another member", stroops);
  // Co-approvers: whoever was picked, else the first others, up to the threshold.
  const picked = others.filter((m) => extra.includes(m.name));
  const coApprovers = solo ? [] : [...picked, ...others.filter((m) => !picked.includes(m))].slice(0, threshold - 1);
  const approvers = [payer, ...coApprovers];
  const ready = !busy && view !== null && stroops !== null && toOk;

  const others_ = coApprovers.map((m) => m.name).join(" and ");
  const ask = () =>
    stroops !== null &&
    runFlow(async (fees) => {
      setRequest(null);
      const log = new Steps(setSteps);
      try {
        const started = await startPaymentRequest(chain, fees, record, { to, toName, amount: stroops, approvers, signHere: [payer] }, log);
        setRequest(started);
        addActivity({ tone: "info", text: `${payer.name} asked ${others_} to approve ${formatXlm(stroops)} XLM to ${toName}` });
      } catch (e) {
        addActivity({ tone: "refused", text: `${payer.name}'s request for ${formatXlm(stroops)} XLM to ${toName} failed. ${explain(e, castOf(record))}` });
      }
    });

  const run = (who: Member[]) =>
    stroops !== null &&
    runFlow(async (fees) => {
      const names = who.map((m) => m.name).join(" and ");
      const log = new Steps(setSteps);
      try {
        const sent = await pay(chain, fees, record, { to, amount: stroops, approvers: who }, log);
        addActivity({ tone: "ok", text: `${names} paid ${formatXlm(stroops)} XLM to ${toName}${who.length === 1 ? " (solo)" : ""}`, tx: sent.hash });
      } catch (e) {
        // A solo try the app already knew was over a rule: say which, in the same words as the hint.
        const reason = who.length === 1 && !solo ? why : explain(e, castOf(record));
        addActivity({ tone: "refused", text: `${names}: ${formatXlm(stroops)} XLM to ${toName} refused by the family contract. ${reason}` });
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
              <strong>{payer.name} can approve this alone.</strong>{" "}
              {cap !== null
                ? `It's within the ${formatXlmShort(cap)} XLM per-payment limit and today's allowance (${formatXlm(left)} XLM left).`
                : `It fits today's allowance (${formatXlm(left)} XLM left).`}
            </>
          ) : (
            <>
              <strong>
                Needs {threshold} approvals: {approvers.map((m) => m.name).join(" and ")}.
              </strong>{" "}
              {why}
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
          <button type="button" onClick={ask} disabled={!ready} data-testid="ask">
            Send {others_} an approval link
          </button>
        )}
        {!solo && stroops !== null && (
          <button type="button" className="ghost" onClick={() => run([payer])} disabled={!ready} data-testid="pay-alone">
            Try with {payer.name} alone
          </button>
        )}
      </div>
      {!solo && stroops !== null && (
        <small className="hint">"Try with {payer.name} alone" sends it anyway, to show the family contract refusing it on chain, not just this app.</small>
      )}
      <StepList steps={steps} testId="pay-steps" />
      {request && (
        <RequestBox
          key={request.request.entry.toXDR("base64")}
          started={request}
          names={request.details.approvers.filter((a) => !a.signed).map((a) => record.members.find((m) => m.wallet === a.wallet)?.name ?? "a member")}
          onSettled={(who) => {
            addActivity({ tone: "ok", text: `${who} approved from the link; the family paid ${formatXlm(request.details.transfer?.amount ?? 0n)} XLM to ${request.request.payeeName}` });
            refresh();
          }}
          onClose={() => setRequest(null)}
        />
      )}
    </Card>
  );
}

/**
 * Why one person can't approve this alone, how much they could pay alone,
 * and who else can approve it, in plain words.
 */
function whyShared(check: SoloCheck, budget: Budget | null, payer: string, others: string, amount: bigint): string {
  const cap = budget?.perPayment ?? null;
  const left = check.left;
  const amountText = `${formatXlm(amount)} XLM`;
  if (!budget) return `There's no allowance for paying alone, so ${others} needs to approve.`;
  if (check.overAllowance && left <= 0n) {
    const reset = budget.resetsAt > Date.now() / 1000 ? ` It resets in ${timeLeft(budget.resetsAt)}.` : "";
    return `Today's allowance is used up, so ${others} needs to approve.${reset}`;
  }
  const reasons: string[] = [];
  if (check.overCap && cap !== null) reasons.push(`${amountText} is over the ${formatXlmShort(cap)} XLM limit for one payment`);
  if (check.overAllowance) reasons.push(`only ${formatXlm(left)} XLM of today's allowance is left`);
  const sentence = reasons.join(", and ");
  const most = cap !== null && cap < left ? cap : left;
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}. ${payer} can pay up to ${formatXlmShort(most)} XLM alone, or ${others} approves the ${amountText}.`;
}

/** The link and QR code for a request, and its status until it's used or expires. */
function RequestBox({ started, names, onSettled, onClose }: { started: StartedRequest; names: string[]; onSettled: (who: string) => void; onClose: () => void }) {
  const { chain } = useEnv();
  const link = useMemo(() => requestUrl(started.request), [started]);
  const [state, setState] = useState<"waiting" | "done" | "expired">("waiting");
  const [latest, setLatest] = useState<number | null>(null);
  const who = names.join(" and ");

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const [used, ledger] = await Promise.all([requestUsed(chain, started.details), chain.latestLedger()]);
        if (stopped) return;
        setLatest(ledger);
        if (used) {
          setState("done");
          onSettled(who);
          return;
        }
        if (ledger >= started.details.validUntil) {
          setState("expired");
          return;
        }
      } catch {
        // A failed check is retried on the next tick.
      }
      if (!stopped) timer = setTimeout(tick, 4000);
    };
    timer = setTimeout(tick, 1000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
    // onSettled is called once, when the request is used.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chain, started]);

  return (
    <div className={`request-box ${state}`} data-testid="request" data-state={state}>
      {state === "waiting" && <QrCode text={link} label={`Approval link for ${who}`} size={300} />}
      <div className="request-text">
        {state === "waiting" && (
          <>
            <p>
              <strong>Waiting for {who}.</strong>{" "}
              {names.length > 1
                ? `Send them the link, or scan the code. Each approves with a passkey on their own phone, and the last one sends the payment.`
                : `Send ${who} the link, or scan the code with ${who}'s phone. ${who} approves there with a passkey, and that phone sends the payment.`}
            </p>
            <div className="actions">
              <CopyButton text={link} testId="copy-request">
                Copy link
              </CopyButton>
              {"share" in navigator && (
                <button type="button" onClick={() => navigator.share({ title: "Approve a family payment", url: link }).catch(() => {})}>
                  Share
                </button>
              )}
              <a className="button-link" href={link} target="_blank" rel="noreferrer" data-testid="open-request">
                Open as {who} here
              </a>
            </div>
            <p className="muted small">
              Works once{latest !== null ? `, for about ${ledgersLeft(started.details.validUntil, latest)}` : ""}. The link holds no key: without {who}'s
              passkey it can't move anything.
            </p>
          </>
        )}
        {state === "done" && (
          <p>
            <strong>{who} approved.</strong> The payment went through.
          </p>
        )}
        {state === "expired" && <p>This request expired before {who} approved it. Nothing was paid.</p>}
        <button type="button" className="link" onClick={onClose}>
          {state === "waiting" ? "Stop watching" : "Close"}
        </button>
      </div>
    </div>
  );
}
