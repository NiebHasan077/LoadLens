import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import { formatDay, formatTime, timesLabel, weekDatesLabel } from "@/lib/loadlens/calendar-display";
import { LARGEST_CALENDAR, readCalendar } from "@/lib/loadlens/calendar-file";
import {
  daysToRead,
  offersFrom,
  problemWith,
  type Offer,
  type WeekItems,
} from "@/lib/loadlens/calendar-import";
import { canvasFeedUrl, NOT_CANVAS_LINK_MESSAGE } from "@/lib/loadlens/canvas-link";
import { placeOf } from "@/lib/loadlens/event-form";
import type { PlannedWeek } from "@/lib/loadlens/persistence";
import { weekOf, type PlannerWeek } from "@/lib/loadlens/planner-week";
import type { PlanningSettings } from "@/lib/loadlens/types";
import { Dialog } from "../Dialog";
import { CanvasLink } from "./CanvasLink";
import { EventTypeAndPlace } from "./EventTypeAndPlace";
import { requestCanvasCalendar, type CanvasAnswer } from "./request-canvas-calendar";
import {
  connectCanvas,
  disconnectCanvas,
  rememberDecisions,
  useCanvasCalendar,
} from "./useCanvasCalendar";

type Found = { isCanvas: boolean; known: number; offers: Offer[]; unreadable: number };

const SECTIONS: Array<{ hint: string; kind: Offer["kind"]; title: string }> = [
  {
    kind: "change",
    title: "Moved in your calendar",
    hint: "The ones you tick move in your week too.",
  },
  {
    kind: "events",
    title: "Events",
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
  if (offer.kind === "events" && offer.overlaps.length > 0) return `Overlaps ${listOf(offer.overlaps)}`;
  if (offer.isDecided) return "You left this out or deleted it before";
  return offer.kind === "events" && offer.isFree ? "Your calendar shows this time as free" : null;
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
 * Reads the student's Canvas calendar or a calendar file, and shows what it
 * offers the week, so that only what the student ticks enters it. A connected
 * Canvas calendar is read as the dialog opens. A file never leaves the browser.
 */
export function CalendarImportDialog({
  current,
  isDemo,
  isWeekOver,
  onAdd,
  onClose,
  otherWeek,
  settings,
}: {
  current: WeekItems;
  isDemo: boolean;
  isWeekOver: boolean;
  onAdd: (offers: Offer[]) => void;
  onClose: () => void;
  /** The week that is planned beside the one on screen, whose deadlines are known too. */
  otherWeek?: PlannedWeek;
  settings: PlanningSettings;
}) {
  const obstacle = isDemo
    ? "This is the demo week, and its dates are set. Reset weekly data starts your own week, which can take your calendar."
    : isWeekOver
      ? "This week is over. Start the new week first, and then import your calendar into it."
      : null;
  const canvas = useCanvasCalendar();
  // The Canvas link that is being read. Another object is another request.
  const [reading, setReading] = useState(() => canvas && !obstacle ? { url: canvas.url } : null);
  const [found, setFound] = useState<Found | null>(null);
  const [problem, setProblem] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const week = weekOf(settings);

  /** Shows what a calendar offers the week, and says whether the text was one. */
  function show(text: string, isCanvas: boolean, decided: readonly string[]) {
    const calendar = readCalendar(text, daysToRead(settings));
    if (!calendar) return false;
    const { known, offers } = offersFrom(calendar.items, current, settings, Date.now(), {
      decided: new Set(decided),
      otherWeek,
    });
    setFound({ isCanvas, known, offers, unreadable: calendar.unreadable });
    return true;
  }

  const showCanvas = useEffectEvent((url: string, answer: CanvasAnswer) => {
    setReading(null);
    if ("message" in answer) {
      setProblem(answer.message);
    } else if (show(answer.text, true, canvas?.url === url ? canvas.decided : [])) {
      connectCanvas(url);
    } else {
      setProblem("What Canvas sent is not a calendar. Copy the link again from Calendar, then Calendar Feed.");
    }
  });

  useEffect(() => {
    if (!reading) return;
    const request = new AbortController();
    void requestCanvasCalendar(reading.url, request.signal).then((answer) => {
      if (!request.signal.aborted) showCanvas(reading.url, answer);
    });
    return () => request.abort();
  }, [reading]);

  /** Drops what was read, or is being read, from either calendar. */
  function clear() {
    setReading(null);
    setFound(null);
    setProblem("");
  }

  function clearWithFile() {
    clear();
    // The browser would not report the same file when it is chosen again.
    if (fileRef.current) fileRef.current.value = "";
  }

  function readCanvas(link: string) {
    clearWithFile();
    const url = canvasFeedUrl(link);
    if (url) setReading({ url });
    else setProblem(NOT_CANVAS_LINK_MESSAGE);
  }

  async function readFile({ currentTarget: input }: ChangeEvent<HTMLInputElement>) {
    const file = input.files?.[0];
    clear();
    if (!file) return;
    if (file.size > LARGEST_CALENDAR) {
      setProblem("This file is too large to be one student's calendar. Export a single calendar, then try again.");
      return;
    }
    const text = await file.text().catch(() => "");
    // The student may have chosen another file in the meantime.
    if (input.files?.[0] !== file) return;
    if (!show(text, false, [])) setProblem("This file is not a calendar. Choose one whose name ends in .ics.");
  }

  function change(changed: Offer) {
    setProblem("");
    setFound((before) => before && {
      ...before,
      offers: before.offers.map((offer) => offer.id === changed.id ? changed : offer),
    });
  }

  // Canvas is read again next time, so to take nothing of what had a tick is an answer too.
  const leavesAllOut = found !== null && found.isCanvas
    && found.offers.some(({ isSuggested }) => isSuggested)
    && !found.offers.some(({ isTaken }) => isTaken);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!found) return;
    const nextProblem = leavesAllOut ? null : problemWith(current, found.offers, settings, Date.now());
    if (nextProblem) {
      setProblem(nextProblem);
      return;
    }
    if (leavesAllOut) onClose();
    else onAdd(found.offers);
    rememberDecisions(found.offers);
  }

  return (
    <Dialog
      closeLabel="Close calendar import"
      description={obstacle
        ?? "LoadLens shows what it finds in your calendar. Nothing enters your week until you add it."}
      kicker="Your calendar"
      onClose={onClose}
      title="Import a calendar"
    >
      {!obstacle && (
        <CanvasLink
          calendar={canvas}
          onDisconnect={() => {
            clearWithFile();
            disconnectCanvas();
          }}
          onRead={readCanvas}
        />
      )}
      <form className="calendar-editor-form" onSubmit={submit}>
        {!obstacle && (
          <label className="editor-wide">
            Or a calendar file (.ics)
            <input
              accept=".ics,text/calendar"
              className="import-file"
              onChange={readFile}
              ref={fileRef}
              type="file"
            />
          </label>
        )}
        {!obstacle && !found && (
          <div className="import-help editor-wide">
            <p>Your browser reads the file itself and sends it nowhere. How to get one:</p>
            <ul>
              <li><b>Google Calendar</b>, on a computer: a calendar&apos;s Settings and sharing, then Export calendar</li>
              <li><b>Calendar on a Mac</b>: File, Export, then Export again</li>
            </ul>
          </div>
        )}
        <div className="editor-wide" role="status">
          {reading && <p className="import-summary">Reading your Canvas calendar…</p>}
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
            <button className="primary-button" type="submit">
              {leavesAllOut ? "Leave these out" : "Add to my week"}
            </button>
          )}
        </div>
      </form>
    </Dialog>
  );
}
