import type { Keypair } from "@stellar/stellar-sdk";
import { useCallback, useEffect, useState } from "react";
import { castOf, explain, readFamily, setAllowance, setPaymentCap, soloLeft, topUp, type FamilyView } from "../knotless/flows";
import { withActivity, type ActivityItem, type FamilyRecord } from "../knotless/store";
import { Steps, type Step } from "../knotless/steps";
import { formatXlmShort, STROOPS_PER_XLM, xlmToStroops } from "../stellar/chain";
import { AddressChip, Card, ExplorerLink, shorten, StepList, timeLeft, Xlm } from "./bits";
import { useEnv } from "./env";
import { MembersPanel } from "./Members";
import { PayPanel } from "./PayPanel";

export type UpdateRecord = (change: (record: FamilyRecord) => FamilyRecord) => void;

/** Runs a flow with the fee payer while nothing else runs, then refreshes the view. */
export type RunFlow = <T>(work: (payer: Keypair) => Promise<T>) => Promise<T>;

export interface PanelProps {
  record: FamilyRecord;
  view: FamilyView | null;
  busy: boolean;
  runFlow: RunFlow;
  update: UpdateRecord;
  addActivity: (item: Omit<ActivityItem, "at">) => void;
  /** Reads the family again from the chain. */
  refresh: () => void;
}

export function Dashboard({ record, update, onForget }: { record: FamilyRecord; update: UpdateRecord; onForget: () => void }) {
  const { chain, payer } = useEnv();
  const [view, setView] = useState<FamilyView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const fees = await payer();
      setView(await readFamily(chain, fees.publicKey(), record));
      setLoadError(null);
    } catch (e) {
      setLoadError(explain(e, castOf(record)));
    } finally {
      setRefreshing(false);
    }
  }, [chain, payer, record]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const runFlow: RunFlow = async (work) => {
    setBusy(true);
    try {
      return await work(await payer());
    } finally {
      setBusy(false);
      void refresh();
    }
  };
  const addActivity = (item: Omit<ActivityItem, "at">) => update((r) => withActivity(r, item));
  // Actions wait for fresh numbers, so a choice is never made on a stale allowance.
  const props: PanelProps = { record, view, busy: busy || refreshing, runFlow, update, addActivity, refresh: () => void refresh() };

  return (
    <div className="dashboard">
      <BalanceCard {...props} onForget={onForget} loadError={loadError} />
      <div className="dash-grid">
        <PayPanel {...props} />
        <div className="stack">
          <AllowanceCard {...props} />
          <RulesCard {...props} />
        </div>
        <MembersPanel {...props} />
        <ActivityCard {...props} />
      </div>
    </div>
  );
}

function BalanceCard({ record, view, busy, runFlow, addActivity, onForget, loadError }: PanelProps & { onForget: () => void; loadError: string | null }) {
  const { chain } = useEnv();
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const add = () =>
    runFlow(async (fees) => {
      setError(null);
      try {
        const sent = await topUp(chain, fees, record, 100n * STROOPS_PER_XLM);
        addActivity({ tone: "info", text: "Added 100 test XLM to the family account", tx: sent.hash });
      } catch (e) {
        setError(explain(e, castOf(record)));
      }
    });
  return (
    <Card className="balance-card" testId="balance-card">
      <div className="balance-row">
        <div>
          <p className="eyebrow">Family account</p>
          <p className="balance" data-testid="balance">
            {view ? <Xlm stroops={view.balance} /> : <span className="placeholder">Reading…</span>}
          </p>
          <p className="muted small">
            <AddressChip id={record.family} /> · a contract account with no key of its own
          </p>
        </div>
        <div className="balance-actions">
          <button type="button" onClick={add} disabled={busy}>
            Add 100 test XLM
          </button>
          {confirming ? (
            <span className="confirm">
              <button type="button" className="danger" onClick={onForget}>
                Forget it here
              </button>
              <button type="button" className="ghost" onClick={() => setConfirming(false)}>
                Keep
              </button>
            </span>
          ) : (
            <button type="button" className="ghost" disabled={busy} onClick={() => setConfirming(true)} title="Forget this family in this browser. It stays on the network.">
              Start over
            </button>
          )}
        </div>
      </div>
      {(loadError || error) && (
        <p className="form-error" role="alert">
          {loadError ? `Could not read the family: ${loadError}` : error}
        </p>
      )}
    </Card>
  );
}

function AllowanceCard({ record, view, busy, runFlow, addActivity }: PanelProps) {
  const { chain } = useEnv();
  // Which rule is being changed: the daily allowance or the per-payment limit.
  const [editing, setEditing] = useState<"allowance" | "cap" | null>(null);
  const [value, setValue] = useState("");
  const [steps, setSteps] = useState<Step[]>([]);
  const budget = view?.budget ?? null;
  const left = soloLeft(budget);
  const open = budget !== null && budget.resetsAt > Date.now() / 1000;
  const spent = open && budget ? budget.spent : 0n;
  const pct = budget && budget.limit > 0n ? Number((spent * 1000n) / budget.limit) / 10 : 0;
  const threshold = view?.threshold ?? record.members.length;
  const approvers = record.members.slice(0, threshold);

  let limit: bigint | null = null;
  try {
    limit = xlmToStroops(value);
  } catch {
    limit = null;
  }

  const what = editing === "cap" ? "per-payment limit" : "daily allowance";
  const change = () =>
    limit !== null &&
    editing !== null &&
    runFlow(async (fees) => {
      const log = new Steps(setSteps);
      try {
        const set = editing === "cap" ? setPaymentCap : setAllowance;
        const sent = await set(chain, fees, record, approvers, limit, log);
        addActivity({ tone: "ok", text: `${approvers.map((m) => m.name).join(" and ")} changed the ${what} to ${value} XLM`, tx: sent.hash });
        setEditing(null);
      } catch (e) {
        addActivity({ tone: "refused", text: `${editing === "cap" ? "Per-payment limit" : "Allowance"} change refused: ${explain(e, castOf(record))}` });
      }
    });
  const edit = (which: "allowance" | "cap") => {
    setValue("");
    setEditing(which);
  };

  return (
    <Card
      title="Daily allowance"
      testId="allowance-card"
      aside={
        !editing && (
          <button type="button" className="link" onClick={() => edit("allowance")} disabled={busy} data-testid="change-allowance">
            Change
          </button>
        )
      }
    >
      {budget ? (
        <>
          <div className="meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Allowance used today">
            <span style={{ width: `${Math.min(100, pct)}%` }} />
          </div>
          <p className="meter-text" data-testid="allowance-left">
            <strong>
              <Xlm stroops={left} />
            </strong>{" "}
            left of <Xlm stroops={budget.limit} digits={0} />
            {open ? <span className="muted"> · resets in {timeLeft(budget.resetsAt)}</span> : <span className="muted"> · nothing spent yet today</span>}
          </p>
          <p className="meter-text" data-testid="payment-cap-text">
            {budget.perPayment !== null ? (
              <>
                Up to <strong>{formatXlmShort(budget.perPayment)} XLM</strong> per payment alone
              </>
            ) : (
              <span className="muted">No per-payment limit</span>
            )}
            {!editing && (
              <>
                {" · "}
                <button type="button" className="link" onClick={() => edit("cap")} disabled={busy} data-testid="change-cap">
                  Change
                </button>
              </>
            )}
          </p>
        </>
      ) : (
        <p className="placeholder">{view ? "No allowance: every payment needs the threshold." : "Reading…"}</p>
      )}
      {editing && (
        <div className="inline-form">
          <span className="input-unit">
            <input
              inputMode="decimal"
              value={value}
              placeholder={editing === "cap" ? "50" : "150"}
              onChange={(e) => setValue(e.target.value)}
              aria-label={editing === "cap" ? "New per-payment limit in XLM" : "New daily allowance in XLM"}
              disabled={busy}
            />
            <span>XLM</span>
          </span>
          <button type="button" className="primary" onClick={change} disabled={busy || limit === null}>
            Approve as {approvers.map((m) => m.name).join(" + ")}
          </button>
          <button type="button" className="ghost" onClick={() => setEditing(null)} disabled={busy}>
            Cancel
          </button>
          <small className="hint">A rule change: it needs {threshold} approvals, never just one.</small>
        </div>
      )}
      <StepList steps={steps} />
    </Card>
  );
}

function RulesCard({ record, view }: PanelProps) {
  const threshold = view?.threshold ?? record.members.length;
  const cap = view?.budget?.perPayment ?? null;
  return (
    <Card title="Rules on chain" testId="rules-card">
      <ul className="rules">
        <li>
          <strong>Any one of you</strong> can pay alone
          {cap !== null ? ` up to ${formatXlmShort(cap)} XLM at a time, within the daily allowance.` : ", up to the daily allowance."}
        </li>
        <li>
          <strong>
            {threshold} of {record.members.length}
          </strong>{" "}
          for {cap !== null ? "anything over the per-payment limit or the allowance" : "bigger payments"}, any other call, and every rule change.
        </li>
        <li>
          <strong>Loop guard:</strong> an approving wallet must run vetted leaf code (member wallet <code className="mono">{shorten(record.walletCode, 6, 4)}</code>),
          checked at every authorization. <a href="#/lab">Why</a>
        </li>
      </ul>
    </Card>
  );
}

function ActivityCard({ record }: PanelProps) {
  return (
    <Card title="Activity" className="activity-card" testId="activity">
      {record.activity.length === 0 ? (
        <p className="placeholder">Payments and refusals show up here.</p>
      ) : (
        <ul className="activity">
          {record.activity.map((item) => (
            <li key={`${item.at}-${item.text}`} className={item.tone}>
              <span className="when">{new Date(item.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
              <span className="what">{item.text}</span>
              {item.tx && <ExplorerLink link={{ kind: "tx", id: item.tx }} />}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
