import type { Plan, WorkRhythm } from "@/lib/loadlens/types";

const workRhythmLabels: Record<WorkRhythm, string> = {
  "early-bird": "Early bird · mornings",
  flexible: "Flexible · no strong preference",
  "night-owl": "Night owl · evenings",
};

/** The calendar toolbar's control for the time of day the student prefers to work. */
export function WorkRhythmSelect({
  onChange,
  value,
}: {
  onChange: (workRhythm: WorkRhythm) => void;
  value: WorkRhythm;
}) {
  return (
    <label className="work-rhythm-control">
      <span>Work rhythm</span>
      <select
        aria-label="Preferred work rhythm"
        onChange={(event) => onChange(event.target.value as WorkRhythm)}
        value={value}
      >
        <option value="flexible">Flexible</option>
        <option value="early-bird">Early bird</option>
        <option value="night-owl">Night owl</option>
      </select>
    </label>
  );
}

/** The review rail's card that names the work rhythm and counts the blocks outside it. */
export function WorkRhythmCard({ plan, workRhythm }: { plan: Plan; workRhythm: WorkRhythm }) {
  return (
    <section className="rail-card preference-card">
      <span className="section-kicker">Personal preference</span>
      <h2>{workRhythmLabels[workRhythm]}</h2>
      <p>
        LoadLens favors this time of day after satisfying deadlines and load balance. It never schedules outside your available hours.
      </p>
      {workRhythm !== "flexible" && (
        <small>
          {plan.metrics.workRhythmViolations
            ? `${plan.metrics.workRhythmViolations} ${plan.metrics.workRhythmViolations === 1 ? "block falls" : "blocks fall"} outside this rhythm while remaining within availability and deadline rules.`
            : "Every flexible-work block matches this rhythm."}
        </small>
      )}
    </section>
  );
}
