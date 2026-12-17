import { Asset } from "@stellar/stellar-sdk";
import { useEffect, useMemo, useState } from "react";
import { explain } from "../knotless/flows";
import {
  approve,
  decodeRequest,
  describe,
  localSigners,
  requestUrl,
  requestUsed,
  submitRequest,
  type ApprovalRequest,
  type LocalSigner,
} from "../knotless/requests";
import { loadFamily, withActivity, type FamilyRecord } from "../knotless/store";
import { Steps, type Step } from "../knotless/steps";
import { formatXlm } from "../stellar/chain";
import { AddressChip, Card, CopyButton, ExplorerLink, ledgersLeft, QrCode, StepList } from "./bits";
import type { UpdateRecord } from "./Dashboard";
import { useEnv } from "./env";

interface ChainState {
  latest: number;
  used: boolean;
  threshold: number | null;
  members: string[];
}

/** The page a member opens from an approval link, on their own device. */
export function ApprovePage({ encoded, update }: { encoded: string; update: UpdateRecord }) {
  const { network } = useEnv();
  const parsed = useMemo(() => {
    try {
      return { request: decodeRequest(encoded), error: null };
    } catch (e) {
      return { request: null, error: e instanceof Error ? e.message : String(e) };
    }
  }, [encoded]);

  if (!parsed.request) {
    return (
      <Card title="Approval request">
        <p className="form-error">{parsed.error}</p>
      </Card>
    );
  }
  if (parsed.request.network !== network.name) {
    const url = requestUrl(parsed.request);
    return (
      <Card title="Approval request">
        <p>
          This request is for {parsed.request.network === "local" ? "a local network" : "testnet"}. <a href={url}>Open it there</a>.
        </p>
      </Card>
    );
  }
  return <Approval request={parsed.request} update={update} />;
}

function Approval({ request, update }: { request: ApprovalRequest; update: UpdateRecord }) {
  const { chain, network, payer } = useEnv();
  const [entry, setEntry] = useState(request.entry);
  const details = useMemo(() => describe(entry), [entry]);
  const asReceived = useMemo(() => describe(request.entry).approvers, [request.entry]);
  const record: FamilyRecord | null = useMemo(() => loadFamily(network.name), [network.name]);
  const [chainState, setChainState] = useState<ChainState | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [paid, setPaid] = useState<string | null>(null);

  // Labels: this browser's own family names first, then the link's.
  const nameOf = (address: string): string => {
    const local = record?.family === details.family ? record.members.find((m) => m.wallet === address)?.name : undefined;
    if (local) return local;
    const i = asReceived.findIndex((a) => a.wallet === address);
    if (i >= 0 && request.approverNames[i]) return request.approverNames[i];
    if (address === details.transfer?.to && request.payeeName) return request.payeeName;
    return "";
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const fees = await payer();
        const [latest, used, config] = await Promise.all([
          chain.latestLedger(),
          requestUsed(chain, details),
          chain.read<{ threshold: number; members: string[] }>(fees.publicKey(), details.family, "config").catch(() => null),
        ]);
        if (!cancelled) setChainState({ latest, used, threshold: config ? Number(config.threshold) : null, members: config?.members ?? [] });
      } catch (e) {
        if (!cancelled) setError(explain(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [chain, payer, details]);

  const native = details.transfer?.token === Asset.native().contractId(network.passphrase);
  const waiting = details.approvers.filter((a) => !a.signed);
  const signers = localSigners(details, record);
  const expired = chainState !== null && chainState.latest >= details.validUntil;
  const closed = paid !== null || chainState?.used === true || expired;
  // After approving here, if others still have to approve, pass the link on.
  const approvedHere = waiting.length < asReceived.filter((a) => !a.signed).length;
  const nextLink = !closed && approvedHere && waiting.length > 0 ? requestUrl({ ...request, entry }) : null;

  const run = async (signer: LocalSigner | null) => {
    setBusy(true);
    setError(null);
    const log = new Steps(setSteps);
    try {
      const fees = await payer();
      const { entry: signed } = await approve(chain, fees.publicKey(), entry, signer, log);
      setEntry(signed);
      if (describe(signed).approvers.every((a) => a.signed)) {
        const sent = await submitRequest(chain, fees, signed, record, log);
        setPaid(sent.hash);
        if (record?.family === details.family) {
          const what = details.transfer ? `${formatXlm(details.transfer.amount)} XLM to ${nameOf(details.transfer.to) || "a payee"}` : details.call.function;
          update((r) => withActivity(r, { tone: "ok", text: `Approved from a link: ${what}`, tx: sent.hash }));
        }
      } else {
        log.note("Your approval is in. Send the new link to the next person");
      }
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="approve">
      <section className="hero">
        <p className="eyebrow">Approval request</p>
        <h1>
          {request.from} asks you to approve {details.transfer ? "a family payment" : "a family action"}.
        </h1>
      </section>

      <div className="approve-grid">
        <Card title="What you're approving" testId="request-details">
          {details.transfer ? (
            <>
              <p className="balance">{native ? <>{formatXlm(details.transfer.amount)} <span className="unit">XLM</span></> : `${details.transfer.amount} units`}</p>
              <dl className="facts">
                <dt>To</dt>
                <dd>
                  {nameOf(details.transfer.to) && <strong>{nameOf(details.transfer.to)} </strong>}
                  <AddressChip id={details.transfer.to} />
                </dd>
                <dt>From</dt>
                <dd>
                  the family account <AddressChip id={details.family} />
                </dd>
                {!native && (
                  <>
                    <dt>Token</dt>
                    <dd>
                      <AddressChip id={details.transfer.token} />
                    </dd>
                  </>
                )}
              </dl>
            </>
          ) : (
            <>
              <p className="verdict shared">
                <strong>Not a payment.</strong> This calls <code>{details.call.function}</code> on <AddressChip id={details.call.source} />. Approve only if you
                expected it.
              </p>
              <pre className="args">{JSON.stringify(details.call.args, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2)}</pre>
            </>
          )}
          {details.nestedCalls > 0 && <p className="form-error">It also covers {details.nestedCalls} further calls. Knotless never asks for that.</p>}
          <dl className="facts">
            <dt>Expires</dt>
            <dd>{chainState === null ? "…" : expired ? "expired" : `in about ${ledgersLeft(details.validUntil, chainState.latest)}`}</dd>
          </dl>
          <p className="muted small">The amount, the addresses and the approvers come from what you sign. Names come from the link.</p>
        </Card>

        <Card title="Approvals" testId="request-approvals">
          <ul className="approvers">
            {details.approvers.map((a) => (
              <li key={a.wallet} className={a.signed ? "signed" : "waiting"}>
                <span className="mark" aria-hidden="true">
                  {a.signed ? "✓" : "○"}
                </span>
                <span>
                  <strong>{nameOf(a.wallet) || "A member"}</strong> <AddressChip id={a.wallet} />
                  {chainState && chainState.members.length > 0 && !chainState.members.includes(a.wallet) && <span className="tag bad">not a member</span>}
                </span>
                <span className="muted small">{a.signed ? "approved" : "waiting"}</span>
              </li>
            ))}
          </ul>
          {chainState?.threshold != null && (
            <p className="muted small">
              The family needs {chainState.threshold} approvals for this. Each is checked on chain by that member's own wallet.
            </p>
          )}

          {chainState?.used && !paid && <p className="verdict solo">Already used: this payment went through.</p>}
          {expired && !chainState?.used && <p className="form-error">This request expired. Nothing was paid.</p>}

          {!closed && waiting.length > 0 && (
            <div className="actions">
              {signers.map((s) => (
                <button key={s.wallet} type="button" className="primary" disabled={busy || chainState === null} onClick={() => run(s)} data-testid={`approve-as-${s.name}`}>
                  Approve as {s.name} on this device
                </button>
              ))}
              <button
                type="button"
                className={signers.length ? "" : "primary"}
                disabled={busy || chainState === null}
                onClick={() => run(null)}
                data-testid="approve-with-passkey"
              >
                Approve with my passkey
              </button>
            </div>
          )}
          <StepList steps={steps} testId="approve-steps" />
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          {paid && (
            <p className="verdict solo" data-testid="approve-done">
              <strong>Done.</strong> The family paid. <ExplorerLink link={{ kind: "tx", id: paid }} />
            </p>
          )}
          {nextLink && (
            <div className="request-box">
              <QrCode text={nextLink} label="Approval link for the next member" />
              <div className="request-text">
                <p>
                  <strong>Send this to the next person.</strong> It carries your approval too.
                </p>
                <CopyButton text={nextLink}>Copy link</CopyButton>
              </div>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
