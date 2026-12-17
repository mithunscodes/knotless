// Small shared pieces: addresses, money, steps, cards.
import { useMemo, useState, type ReactNode } from "react";
import { encode } from "uqr";
import type { Step, StepLink } from "../knotless/steps";
import { formatXlm } from "../stellar/chain";
import { useEnv } from "./env";

export function shorten(id: string, head = 4, tail = 4): string {
  return id.length > head + tail + 1 ? `${id.slice(0, head)}…${id.slice(-tail)}` : id;
}

export function ExplorerLink({ link, children }: { link: StepLink; children?: ReactNode }) {
  const { network } = useEnv();
  const href = network.explorer?.(link.kind, link.id);
  const text = children ?? (link.kind === "tx" ? `tx ${shorten(link.id, 6, 4)}` : shorten(link.id));
  if (!href) return <code className="mono" title={link.id}>{text}</code>;
  return (
    <a className="explorer" href={href} target="_blank" rel="noreferrer" title={link.id}>
      {text}
      <span aria-hidden="true"> ↗</span>
    </a>
  );
}

/** An address, shortened, with a copy button and an explorer link. */
export function AddressChip({ id, kind = id.startsWith("C") ? "contract" : "account" }: { id: string; kind?: StepLink["kind"] }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard?.writeText(id);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };
  return (
    <span className="address-chip">
      <ExplorerLink link={{ kind, id }} />
      <button type="button" className="icon-button" onClick={copy} aria-label="Copy address" title="Copy address">
        {copied ? "✓" : "⧉"}
      </button>
    </span>
  );
}

export function Xlm({ stroops, digits = 2 }: { stroops: bigint; digits?: number }) {
  return (
    <span className="money">
      {formatXlm(stroops, digits)} <span className="unit">XLM</span>
    </span>
  );
}

export function Card({ title, children, aside, className = "", testId }: { title?: ReactNode; children: ReactNode; aside?: ReactNode; className?: string; testId?: string }) {
  return (
    <section className={`card ${className}`} data-testid={testId}>
      {(title || aside) && (
        <header className="card-head">
          {title && <h2>{title}</h2>}
          {aside && <div className="card-aside">{aside}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

const STATUS_LABEL: Record<Step["status"], string> = {
  active: "In progress",
  done: "Done",
  failed: "Failed",
  refused: "Refused",
};

function StatusIcon({ status }: { status: Step["status"] }) {
  if (status === "active") return <span className="spinner" aria-hidden="true" />;
  const path =
    status === "done" ? "M5 10.5l3.2 3.2L15 7" : status === "refused" ? "M10 3l6 2.5v4.3c0 3.6-2.6 6.4-6 7.2-3.4-.8-6-3.6-6-7.2V5.5z" : "M6 6l8 8M14 6l-8 8";
  return (
    <svg className={`status-icon ${status}`} viewBox="0 0 20 20" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

export function StepList({ steps, testId }: { steps: Step[]; testId?: string }) {
  if (steps.length === 0) return null;
  return (
    <ol className="steps" data-testid={testId}>
      {steps.map((step, i) => (
        <li key={i} className={`step ${step.status}`} data-status={step.status}>
          <StatusIcon status={step.status} />
          <div className="step-body">
            <span className="step-label">
              <span className="visually-hidden">{STATUS_LABEL[step.status]}: </span>
              {step.label}
            </span>
            {step.note && <span className="step-note">{step.note}</span>}
          </div>
          {step.link && (
            <span className="step-link">
              <ExplorerLink link={step.link} />
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  disabled,
}: {
  options: { value: T; label: ReactNode }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          className={o.value === value ? "on" : ""}
          onClick={() => onChange(o.value)}
          disabled={disabled}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function timeLeft(untilSecs: number, nowSecs = Date.now() / 1000): string {
  const s = Math.max(0, Math.round(untilSecs - nowSecs));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h} h ${m} min` : `${m} min`;
}

/** A QR code, drawn as one SVG path. */
export function QrCode({ text, label, size = 260 }: { text: string; label: string; size?: number }) {
  const { path, modules } = useMemo(() => {
    const qr = encode(text, { ecc: "L", border: 2 });
    let d = "";
    qr.data.forEach((row, y) =>
      row.forEach((on, x) => {
        if (on) d += `M${x} ${y}h1v1h-1z`;
      }),
    );
    return { path: d, modules: qr.size };
  }, [text]);
  return (
    <svg className="qr" viewBox={`0 0 ${modules} ${modules}`} width={size} height={size} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={modules} height={modules} fill="#fff" />
      <path d={path} fill="#18211e" />
    </svg>
  );
}

/** A button that copies `text`, then says so. */
export function CopyButton({ text, children, testId }: { text: string; children: ReactNode; testId?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={async () => {
        await navigator.clipboard?.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? "Copied" : children}
    </button>
  );
}

/** Roughly how long until a ledger, at about 5 seconds a ledger. */
export function ledgersLeft(until: number, latest: number): string {
  const secs = Math.max(0, until - latest) * 5;
  return timeLeft(Date.now() / 1000 + secs);
}
