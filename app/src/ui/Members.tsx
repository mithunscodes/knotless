import { useState } from "react";
import { castOf, explain, moveToNewPhone, payWithRetiredKey, soloCheck } from "../knotless/flows";
import type { Member } from "../knotless/store";
import { Steps, type Step } from "../knotless/steps";
import { STROOPS_PER_XLM } from "../stellar/chain";
import { AddressChip, Card, StepList } from "./bits";
import { useEnv } from "./env";
import type { PanelProps } from "./Dashboard";

export function MembersPanel(props: PanelProps) {
  const { record } = props;
  return (
    <Card title="Members" className="members-card" testId="members">
      <ul className="members">
        {record.members.map((m) => (
          <MemberRow key={m.wallet} member={m} {...props} />
        ))}
      </ul>
    </Card>
  );
}

function MemberRow({ member, record, view, busy, runFlow, update, addActivity }: PanelProps & { member: Member }) {
  const { chain } = useEnv();
  const [steps, setSteps] = useState<Step[]>([]);
  const keyCount = view?.keyCounts[member.wallet];
  const key = member.keys[0];
  const isMember = view ? view.members.includes(member.wallet) : true;

  const newPhone = () =>
    runFlow(async (fees) => {
      const log = new Steps(setSteps);
      try {
        const moved = await moveToNewPhone(chain, fees, member, key.kind, log);
        update((r) => ({ ...r, members: r.members.map((m) => (m.wallet === member.wallet ? moved : m)) }));
        addActivity({ tone: "info", text: `${member.name} moved to a new phone; the old phone's key was removed from ${member.name}'s wallet` });
      } catch (e) {
        addActivity({ tone: "refused", text: `${member.name}'s new phone: ${explain(e, castOf(record))}` });
      }
    });

  const tryOldPhone = () =>
    runFlow(async (fees) => {
      const log = new Steps(setSteps);
      try {
        // Within the allowance the old key can try alone; past it, others join so the family's rules pass.
        const threshold = view?.threshold ?? record.members.length;
        const others = soloCheck(view?.budget ?? null, STROOPS_PER_XLM).solo ? [] : record.members.filter((m) => m !== member).slice(0, threshold - 1);
        const payment = { to: record.payees[0].address, amount: STROOPS_PER_XLM };
        const sent = await payWithRetiredKey(chain, fees, record, member, others, payment, log);
        addActivity({ tone: "refused", text: `${member.name}'s old phone still paid 1 XLM (unexpected)`, tx: sent.hash });
      } catch (e) {
        addActivity({ tone: "refused", text: `${member.name}'s old phone tried to pay 1 XLM: ${explain(e, castOf(record))}` });
      }
    });

  return (
    <li className="member" data-testid={`member-${member.name}`}>
      <div className="member-main">
        <span className="avatar" aria-hidden="true">
          {member.name.slice(0, 1).toUpperCase()}
        </span>
        <div>
          <p className="member-name">
            {member.name}
            {!isMember && <span className="tag bad">no longer a member</span>}
          </p>
          <p className="muted small">
            Wallet <AddressChip id={member.wallet} />
          </p>
          <p className="muted small">
            {keyCount === undefined ? "…" : `${keyCount} key${keyCount === 1 ? "" : "s"} on the wallet`} · this browser holds{" "}
            {key.kind === "passkey" ? "a passkey" : "a demo key"} ({key.label})
          </p>
        </div>
      </div>
      <div className="member-actions">
        <button type="button" onClick={newPhone} disabled={busy} data-testid={`new-phone-${member.name}`}>
          New phone
        </button>
        {member.retired.length > 0 && (
          <button type="button" className="ghost" onClick={tryOldPhone} disabled={busy} data-testid={`old-phone-${member.name}`}>
            Try the old phone
          </button>
        )}
      </div>
      <StepList steps={steps} />
    </li>
  );
}
