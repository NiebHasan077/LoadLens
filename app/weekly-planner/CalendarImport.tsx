import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import { formatDay, formatDayAndTime, formatTime, timesLabel, weekDatesLabel } from "@/lib/loadlens/calendar-display";
import { LARGEST_CALENDAR } from "@/lib/loadlens/calendar-file";
import {
  changeWeek,
  offersIn,
  problemWith,
  type Found,
  type ImportTarget,
  type Offer,
} from "@/lib/loadlens/calendar-import";
import { canvasFeedUrl, NOT_CANVAS_LINK_MESSAGE } from "@/lib/loadlens/canvas-link";
import { placeOf } from "@/lib/loadlens/event-form";
import { weekOf, type PlannerWeek } from "@/lib/loadlens/planner-week";
import { Dialog } from "../Dialog";
import type { CanvasAnswer } from "./canvas-requests";
import { CanvasLink } from "./CanvasLink";
import { EventTypeAndPlace } from "./EventTypeAndPlace";
import { ImportChoice } from "./ImportChoice";
import type { CanvasCalendar } from "./useCanvasCalendar";

const SECTIONS: Array<{ hint: string; kind: Offer["kind"]; title: string }> = [
  {
    kind: "change",
    title: "Moved in your calendar",
    hint: "The ones you tick move in your week too.",
  },
  {
    kind: "gone",
    title: "No longer in your calendar",
    hint: "The ones you tick leave your week too, with the work that is planned for them.",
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
    ? `${formatDayAndTime(item.startAt, timeZone)}–${formatTime(item.endAt, timeZone)}`
    : item.deadlineAt ? formatDayAndTime(item.deadlineAt, timeZone) : "no date";
  switch (offer.kind) {
    case "change":
      return `Now ${moment(offer.item)}, before ${moment(offer.current)}`;
    case "gone": {
      const events = offer.items.filter((item) => "startAt" in item);
      return events.length > 0 ? timesLabel(events, timeZone) : `Due ${moment(offer.items[0])}`;
    }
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
  if (offer.isDecided) return offer.kind === "gone" ? "You kept this before" : "You left this out or deleted it before";
  switch (offer.kind) {
    case "change":
      return offer.comesAgain ? "Only this date moves. The week after has it at its usual time again" : null;
    case "gone":
      if (offer.doubt === "new-deadline") return "A new deadline in your calendar may be the same work";
      if (offer.doubt === "other-calendar") return "This may be another calendar with the same name";
      return offer.comesAgain ? "It leaves this week only, and the week after has it again" : null;
    case "events":
      if (offer.isOver) return "This is over, and your calendar has no other date for it";
      return offer.isFree ? "Your calendar shows this time as free" : null;
    case "deadline":
    case "all-day":
      return offer.double ? `May be the same as ${offer.double}, which is due that day too` : null;
  }
}

function summaryOf({ known, offers, unreadable }: Found, week: PlannerWeek) {
  const entries = (count: number) => count === 1 ? "1 entry" : `${count} entries`;
  const dates = weekDatesLabel(week);
  return [
    offers.length > 0
      ? `Tick what should ${changeWeek(offers) ? "change in" : "enter"} your week of ${dates}.`
      : known > 0
        ? "Nothing new: your planner has all that this calendar holds for now."
        : `This calendar has no events in your week of ${dates} and nothing due by the end of the next one.`,
    offers.length > 0 && known > 0 && `${entries(known)} of it ${known === 1 ? "is" : "are"} in your planner already.`,
    unreadable > 0 && `${entries(unreadable)} could not be read.`,
  ].filter(Boolean).join(" ");
}

/** What the button says that takes the offers with their ticks. */
function actionFor(offers: Offer[], leavesAllOut: boolean) {
  if (changeWeek(offers)) return leavesAllOut ? "Leave my week as it is" : "Update my week";
  return leavesAllOut ? "Leave these out" : "Add to my week";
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
  return (
    <li>
      <ImportChoice
        isTaken={offer.isTaken}
        note={noteOn(offer)}
        onChange={(isTaken) => onChange({ ...offer, isTaken })}
        title={offer.title}
      >
        {whenOf(offer, timeZone)}
      </ImportChoice>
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
 * Canvas calendar is read as the dialog opens, unless its text is at hand. A
 * file never leaves the browser.
 */
export function CalendarImportDialog({
  canvas,
  canvasText,
  obstacle,
  onAdd,
  onClose,
  target,
}: {
  canvas: CanvasCalendar;
  canvasText?: string;
  /** Why nothing can enter the week on screen, if so. */
  obstacle: string | null;
  /** Takes the offers with their ticks, of which there can be none for Canvas. */
  onAdd: (offers: Offer[], isCanvas: boolean) => void;
  onClose: () => void;
  target: ImportTarget;
}) {
  const [found, setFound] = useState<Found | null>(() => canvasText !== undefined && !obstacle
    ? offersIn(canvasText, true, target, Date.now())
    : null);
  // The Canvas calendar that is being read: the one behind a new link, or for
  // null the connected one. Another object is another request.
  const [reading, setReading] = useState<{ url: string | null } | null>(
    () => canvas.school && !obstacle && !found ? { url: null } : null,
  );
  const [problem, setProblem] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const week = weekOf(target.settings);

  /** Shows what a calendar offers the week, or says what is wrong when the text is none. */
  function show(text: string, isCanvas: boolean, message: string) {
    const calendar = offersIn(text, isCanvas, target, Date.now());
    setFound(calendar);
    setProblem(calendar ? "" : message);
  }

  const readCanvas = useEffectEvent((url: string | null) => canvas.read(url));
  const showCanvas = useEffectEvent((answer: CanvasAnswer) => {
    setReading(null);
    if ("text" in answer) {
      show(answer.text, true, "LoadLens could not read what Canvas sent. Try again in a minute.");
      canvas.endNews();
    } else {
      setProblem(answer.message);
    }
  });

  useEffect(() => {
    if (!reading) return;
    let isCurrent = true;
    void readCanvas(reading.url).then((answer) => {
      if (isCurrent) showCanvas(answer);
    });
    return () => {
      isCurrent = false;
    };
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

  /** Reads the calendar behind what the student has pasted. */
  function connect(link: string) {
    clearWithFile();
    const url = canvasFeedUrl(link);
    if (url) setReading({ url });
    else setProblem(NOT_CANVAS_LINK_MESSAGE);
  }

  function checkAgain() {
    clearWithFile();
    setReading({ url: null });
  }

  /** Says whether the calendar is disconnected now. */
  async function disconnect() {
    clearWithFile();
    const message = await canvas.disconnect();
    setProblem(message ?? "");
    return message === null;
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
    show(text, false, "This file is not a calendar. Choose one whose name ends in .ics.");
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
    const nextProblem = leavesAllOut
      ? null
      : problemWith(target.current, found.offers, target.settings, Date.now());
    if (nextProblem) setProblem(nextProblem);
    else onAdd(found.offers, found.isCanvas);
  }

  return (
    <Dialog
      closeLabel="Close calendar import"
      description={obstacle
        ?? "LoadLens shows what it finds in your calendar. Your week stays as it is until you decide."}
      kicker="Your calendar"
      onClose={onClose}
      title="Import a calendar"
    >
      {!obstacle && canvas.canConnect && (
        <CanvasLink
          onCheckAgain={checkAgain}
          onConnect={connect}
          onDisconnect={disconnect}
          school={canvas.school}
        />
      )}
      <form className="calendar-editor-form" onSubmit={submit}>
        {!obstacle && (
          <label className="editor-wide">
            {canvas.canConnect ? "Or a calendar file (.ics)" : "Calendar file (.ics)"}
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
              {actionFor(found.offers, leavesAllOut)}
            </button>
          )}
        </div>
      </form>
    </Dialog>
  );
}
