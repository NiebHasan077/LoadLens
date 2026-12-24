import { useState, type ChangeEvent, type FormEvent } from "react";
import { formatDay, formatTime, timesLabel, weekDatesLabel } from "@/lib/loadlens/calendar-display";
import { readCalendar } from "@/lib/loadlens/calendar-file";
import {
  daysToRead,
  offersFrom,
  problemWith,
  type Offer,
  type WeekItems,
} from "@/lib/loadlens/calendar-import";
import { placeOf } from "@/lib/loadlens/event-form";
import { weekOf, type PlannerWeek } from "@/lib/loadlens/planner-week";
import type { PlanningSettings } from "@/lib/loadlens/types";
import { Dialog } from "../Dialog";
import { EventTypeAndPlace } from "./EventTypeAndPlace";

/** Far more than a student's calendar holds, and still read in about two seconds. */
const LARGEST_FILE = 15_000_000;

type Found = { known: number; offers: Offer[]; unreadable: number };

const SECTIONS: Array<{ hint: string; kind: Offer["kind"]; title: string }> = [
  {
    kind: "change",
    title: "Moved in your calendar",
    hint: "The ones you tick move in your week too.",
  },
  {
    kind: "events",
    title: "Events this week",
    hint: "An event on campus brings its commutes with it. Classes and work shifts come along into each new week.",
  },
  {
    kind: "deadline",
    title: "Deadlines",
    hint: "Each one waits under Estimate needed until you say how long it takes.",
  },
  {
    kind: "all-day",
    title: "All-day entries",
    hint: "Tick one only if something is due that day.",
  },
];

function listOf(titles: string[]) {
  return new Intl.ListFormat("en-US").format(titles);
}

function whenOf(offer: Offer, timeZone: string) {
  const moment = (item: { deadlineAt?: string } | { startAt: string; endAt: string }) => "startAt" in item
    ? `${formatDay(item.startAt, timeZone)}, ${formatTime(item.startAt, timeZone)}–${formatTime(item.endAt, timeZone)}`
    : item.deadlineAt ? `${formatDay(item.deadlineAt, timeZone)}, ${formatTime(item.deadlineAt, timeZone)}` : "no date";
  switch (offer.kind) {
    case "change":
      return `Now ${moment(offer.item)}, before ${moment(offer.current)}`;
    case "events":
      return timesLabel(offer.events, timeZone);
    case "deadline":
      return `Due ${moment(offer.item)}`;
    case "all-day":
      return formatDay(offer.item.deadlineAt, timeZone);
  }
}

function noteOn(offer: Offer) {
  if (offer.kind !== "events") return null;
  if (offer.overlaps.length > 0) return `Overlaps ${listOf(offer.overlaps)}`;
  return offer.isFree ? "Your calendar shows this time as free" : null;
}

function summaryOf({ known, offers, unreadable }: Found, week: PlannerWeek) {
  const entries = (count: number) => count === 1 ? "1 entry" : `${count} entries`;
  const dates = weekDatesLabel(week);
  return [
    offers.length > 0
      ? `Tick what should enter your week of ${dates}.`
      : known > 0
        ? "Nothing new: your planner has all that this calendar holds for now."
        : `This calendar has no events in your week of ${dates} and nothing due by the end of the next one.`,
    offers.length > 0 && known > 0 && `${entries(known)} of it ${known === 1 ? "is" : "are"} in your planner already.`,
    unreadable > 0 && `${entries(unreadable)} could not be read.`,
  ].filter(Boolean).join(" ");
}

function OfferRow({
  offer,
  onChange,
  timeZone,
}: {
  offer: Offer;
  onChange: (offer: Offer) => void;
  timeZone: string;
}) {
  const note = noteOn(offer);
  return (
    <li>
      <label className="import-choice">
        <input
          checked={offer.isTaken}
          onChange={(event) => onChange({ ...offer, isTaken: event.target.checked })}
          type="checkbox"
        />
        <span>
          <strong>{offer.title}</strong>
          <span>{whenOf(offer, timeZone)}</span>
          {note && <span className="import-note">{note}</span>}
        </span>
      </label>
      {offer.kind === "events" && offer.isTaken && (
        <div aria-label={`Kind and place of ${offer.title}`} className="import-fields" role="group">
          <EventTypeAndPlace
            category={offer.category}
            location={placeOf(offer)}
            onCategoryChange={(category) => onChange({ ...offer, category })}
            onLocationChange={(location) => onChange({ ...offer, location })}
          />
        </div>
      )}
    </li>
  );
}

/**
 * Reads a calendar file in the browser and shows what it offers the week, so
 * that only what the student ticks enters it. The file goes nowhere else.
 */
export function CalendarImportDialog({
  current,
  isDemo,
  isWeekOver,
  onAdd,
  onClose,
  settings,
}: {
  current: WeekItems;
  isDemo: boolean;
  isWeekOver: boolean;
  onAdd: (offers: Offer[]) => void;
  onClose: () => void;
  settings: PlanningSettings;
}) {
  const [found, setFound] = useState<Found | null>(null);
  const [problem, setProblem] = useState("");
  const week = weekOf(settings);

  async function read({ currentTarget: input }: ChangeEvent<HTMLInputElement>) {
    const file = input.files?.[0];
    setFound(null);
    setProblem("");
    if (!file) return;
    if (file.size > LARGEST_FILE) {
      setProblem("This file is too large to be one student's calendar. Export a single calendar, then try again.");
      return;
    }
    const text = await file.text().catch(() => "");
    // The student may have chosen another file in the meantime.
    if (input.files?.[0] !== file) return;
    const calendar = readCalendar(text, daysToRead(settings));
    if (!calendar) {
      setProblem("This file is not a calendar. Choose one whose name ends in .ics.");
      return;
    }
    setFound({ unreadable: calendar.unreadable, ...offersFrom(calendar.items, current, settings, Date.now()) });
  }

  function change(changed: Offer) {
    setProblem("");
    setFound((before) => before && {
      ...before,
      offers: before.offers.map((offer) => offer.id === changed.id ? changed : offer),
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!found) return;
    const nextProblem = problemWith(current, found.offers, settings, Date.now());
    if (nextProblem) setProblem(nextProblem);
    else onAdd(found.offers);
  }

  const obstacle = isDemo
    ? "This is the demo week, and its dates are set. Reset weekly data starts your own week, which can take your calendar."
    : isWeekOver
      ? "This week is over. Start the new week first, and then import your calendar into it."
      : null;
  return (
    <Dialog
      closeLabel="Close calendar import"
      description={obstacle
        ?? "LoadLens reads the file in your browser and shows what it found. Nothing enters your week until you add it."}
      kicker="Calendar file"
      onClose={onClose}
      title="Import a calendar"
    >
      <form className="calendar-editor-form" onSubmit={submit}>
        {!obstacle && (
          <label className="editor-wide">
            Calendar file (.ics)
            <input accept=".ics,text/calendar" className="import-file" onChange={read} type="file" />
          </label>
        )}
        {!obstacle && !found && (
          <ul className="import-help editor-wide">
            <li><b>Google Calendar</b>, on a computer: a calendar&apos;s Settings and sharing, then Export calendar</li>
            <li><b>Calendar on a Mac</b>: File, Export, then Export again</li>
            <li><b>Canvas</b>: Calendar, then Calendar Feed, whose link leads to the file</li>
          </ul>
        )}
        <div className="editor-wide" role="status">
          {found && <p className="import-summary">{summaryOf(found, week)}</p>}
        </div>
        {found && SECTIONS.map(({ hint, kind, title }) => {
          const offers = found.offers.filter((offer) => offer.kind === kind);
          return offers.length > 0 && (
            <section className="import-section editor-wide" key={kind}>
              <h3>{title}</h3>
              <p>{hint}</p>
              <ul>
                {offers.map((offer) => (
                  <OfferRow key={offer.id} offer={offer} onChange={change} timeZone={week.timeZone} />
                ))}
              </ul>
            </section>
          );
        })}
        {problem && <p className="form-error editor-wide" role="alert">{problem}</p>}
        <div className="calendar-editor-actions editor-wide">
          <button className="ghost-button" onClick={onClose} type="button">{obstacle ? "Close" : "Cancel"}</button>
          {found && found.offers.length > 0 && (
            <button className="primary-button" type="submit">Add to my week</button>
          )}
        </div>
      </form>
    </Dialog>
  );
}
