import type { Ref } from "react";
import type { CoachChangeProposal } from "@/lib/loadlens/coach-response";

function Fields({ fields }: { fields: CoachChangeProposal["before"] }) {
  return (
    <dd className="coach-field-list">
      {fields.map((field) => (
        <span key={field.label}><b>{field.label}</b>{field.value}</span>
      ))}
    </dd>
  );
}

/** One change that the Coach proposes: what it does to the item, and to the workload. */
export function CoachProposalCard({ proposal, ref }: {
  proposal: CoachChangeProposal;
  ref: Ref<HTMLElement>;
}) {
  const { displayName } = proposal.target;
  return (
    <article aria-label={`Proposed change for ${displayName}`} className="coach-proposal-card" ref={ref}>
      <div className="coach-proposal-heading">
        <span>Validated change preview</span>
        <strong>{displayName}</strong>
      </div>
      <dl>
        <div className="wide"><dt>What you requested</dt><dd>{proposal.requestedSummary}</dd></div>
        <div><dt>Current</dt><Fields fields={proposal.before} /></div>
        <div><dt>Proposed</dt><Fields fields={proposal.after} /></div>
        <div className="wide">
          <dt>Validated workload effects</dt>
          <dd className="coach-impact-list">
            {proposal.impact.map(({ after, before, id, label }) => (
              <span key={id}>
                <b>{label}</b>
                {before === after ? `${after}, as before` : `${before} → ${after}`}
              </span>
            ))}
          </dd>
        </div>
        {proposal.warnings.length > 0 && (
          <div className="wide coach-warning-list">
            <dt>Needs attention</dt>
            <dd>{proposal.warnings.join(" ")}</dd>
          </div>
        )}
      </dl>
    </article>
  );
}
