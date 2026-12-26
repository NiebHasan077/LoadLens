import type { Plan, WorkRhythm } from "@/lib/loadlens/types";

const WORK_RHYTHMS: Array<{ name: string; time: string; value: WorkRhythm }> = [
  { value: "early-bird", name: "Early bird", time: "mornings" },
  { value: "flexible", name: "Flexible", time: "any time" },
  { value: "night-owl", name: "Night owl", time: "evenings" },
];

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
        {WORK_RHYTHMS.map(({ name, value: rhythm }) => <option key={rhythm} value={rhythm}>{name}</option>)}
      </select>
    </label>
  );
}

/** The same choice for a student who may not have made it yet, when `value` is null and nothing is marked. */
export function WorkRhythmChoice({
  onChange,
  value,
}: {
  onChange: (workRhythm: WorkRhythm) => void;
  value: WorkRhythm | null;
}) {
  return (
    <fieldset aria-label="When you like to work" className="weekday-picker rhythm-picker">
      {WORK_RHYTHMS.map(({ name, time, value: rhythm }) => (
        <label className={rhythm === value ? "selected" : ""} key={rhythm}>
          <input checked={rhythm === value} name="work-rhythm" onChange={() => onChange(rhythm)} type="radio" />
          <b>{name}</b> <small>{time}</small>
        </label>
      ))}
    </fieldset>
  );
}

/** The review rail's card that names the work rhythm and counts the blocks outside it. */
export function WorkRhythmCard({ plan, workRhythm }: { plan: Plan; workRhythm: WorkRhythm }) {
  const { name, time } = WORK_RHYTHMS.find(({ value }) => value === workRhythm)!;
  return (
    <section className="rail-card preference-card">
      <span className="section-kicker">Personal preference</span>
      <h2>{name} · {time}</h2>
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
