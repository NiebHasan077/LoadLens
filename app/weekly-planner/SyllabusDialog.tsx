import { useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { formatDay, formatTime } from "@/lib/loadlens/calendar-display";
import type { ImportTarget } from "@/lib/loadlens/calendar-import";
import {
  LONGEST_SYLLABUS,
  problemWithSyllabus,
  syllabusOffers,
  type SyllabusOffer,
} from "@/lib/loadlens/syllabus";
import { zoneAbbreviation } from "@/lib/loadlens/zoned-time";
import { useAiConsent } from "../AiConsent";
import { Dialog } from "../Dialog";
import { useRequestSignal } from "../useRequestSignal";
import { ImportChoice } from "./ImportChoice";
import { requestSyllabus } from "./request-syllabus";
import { readSyllabusFile } from "./syllabus-file";

type Found = { known: number; offers: SyllabusOffer[]; past: number; unusable: number };

function summaryOf({ known, offers, past, unusable }: Found) {
  const count = (number: number, one: string, more: string) => number > 0 && `${number} ${number === 1 ? one : more}.`;
  return [
    offers.length > 0
      ? "Tick what should enter your planner."
      : known > 0
        ? "Nothing new: your planner has every deadline that the AI found."
        : "The AI found no deadline in this text that is still ahead.",
    offers.length > 0 && count(known, "deadline is in your planner already", "deadlines are in your planner already"),
    count(past, "deadline is over", "deadlines are over"),
    count(unusable, "entry had no date that LoadLens can use", "entries had no date that LoadLens can use"),
  ].filter(Boolean).join(" ");
}

function doubtAbout({ double, isSettled, quote }: SyllabusOffer) {
  if (double) return `Your planner already has ${double}. Tick this one only if it is something else.`;
  if (!quote) return "LoadLens could not find this in your text, so check it before you tick it.";
  return isSettled ? null : "LoadLens cannot confirm from these words when this is due, so check it before you tick it.";
}

function noteOn(offer: SyllabusOffer) {
  const { deadlineAt, givenIn } = offer;
  const conversion = givenIn
    && `LoadLens turned ${formatDay(deadlineAt, givenIn)}, ${formatTime(deadlineAt, givenIn)} ${zoneAbbreviation(deadlineAt, givenIn)} into your time.`;
  return [conversion, doubtAbout(offer)].filter(Boolean).join(" ") || null;
}

function tooLongProblem({ length }: string) {
  return length > LONGEST_SYLLABUS
    ? `This text has ${length.toLocaleString("en-US")} characters, and the AI reads at most ${LONGEST_SYLLABUS.toLocaleString("en-US")} at once. Keep the part with the deadlines.`
    : "";
}

/** Takes the focus as it appears, so that a screen reader goes on there. */
function focusAtOnce(element: HTMLElement | null) {
  element?.focus();
}

/**
 * Has an AI model look for the deadlines in a syllabus, and shows what it found
 * beside the words that say so. The text is in a field before it is sent, also
 * that of a file, so the student sees what the AI will get. Only what they tick
 * enters the planner.
 */
export function SyllabusDialog({
  obstacle,
  onAdd,
  onClose,
  target,
}: {
  /** Why nothing can enter the week on screen, if so. */
  obstacle: string | null;
  onAdd: (offers: SyllabusOffer[]) => void;
  onClose: () => void;
  target: ImportTarget;
}) {
  const { withConsent } = useAiConsent();
  const { timezone: timeZone } = target.settings;
  const [text, setText] = useState("");
  const [waitingFor, setWaitingFor] = useState<"ai" | "file" | null>(null);
  const [found, setFound] = useState<Found | null>(null);
  const [problem, setProblem] = useState("");
  const textRef = useRef<HTMLTextAreaElement>(null);
  const requestSignal = useRequestSignal();

  async function readFile({ currentTarget: input }: ChangeEvent<HTMLInputElement>) {
    const file = input.files?.[0];
    if (!file) return;
    setProblem("");
    setWaitingFor("file");
    const read = await readSyllabusFile(file);
    setWaitingFor(null);
    if ("problem" in read) {
      setProblem(read.problem);
    } else {
      setText(read.text);
      setProblem(tooLongProblem(read.text));
    }
  }

  async function findDeadlines() {
    setWaitingFor("ai");
    const answer = await requestSyllabus(text, timeZone, requestSignal());
    setWaitingFor(null);
    if ("message" in answer) setProblem(answer.message);
    else setFound({ ...answer, ...syllabusOffers(answer.deadlines, target) });
  }

  function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextProblem = text.trim() ? tooLongProblem(text) : "Choose a file, or paste the text of a syllabus.";
    setProblem(nextProblem);
    if (!nextProblem) withConsent(findDeadlines);
  }

  function change(changed: SyllabusOffer) {
    setProblem("");
    setFound((before) => before && {
      ...before,
      offers: before.offers.map((offer) =>
        offer.title === changed.title && offer.deadlineAt === changed.deadlineAt ? changed : offer),
    });
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!found) return;
    const nextProblem = problemWithSyllabus(target.current, found.offers, Date.now());
    if (nextProblem) setProblem(nextProblem);
    else onAdd(found.offers);
  }

  function changeText() {
    // The field is there again before it takes the focus.
    flushSync(() => {
      setFound(null);
      setProblem("");
    });
    textRef.current?.focus();
  }

  return (
    <Dialog
      closeLabel="Close syllabus"
      description={obstacle
        ?? "The AI looks for the deadlines of your course. Nothing enters your planner until you add it."}
      kicker="Your courses"
      onClose={onClose}
      title="Read a syllabus"
    >
      {obstacle ? (
        <div className="calendar-editor-actions">
          <button className="ghost-button" onClick={onClose} type="button">Close</button>
        </div>
      ) : found ? (
        <form className="calendar-editor-form" onSubmit={add}>
          <p className="import-summary editor-wide" ref={focusAtOnce} tabIndex={-1}>{summaryOf(found)}</p>
          {found.offers.length > 0 && (
            <section className="import-section editor-wide">
              <h3>Deadlines</h3>
              <p>Each one waits under Estimate needed until you say how long it takes.</p>
              <ul>
                {found.offers.map((offer) => (
                  <li key={`${offer.title} ${offer.deadlineAt}`}>
                    <ImportChoice
                      isTaken={offer.isTaken}
                      note={noteOn(offer)}
                      onChange={(isTaken) => change({ ...offer, isTaken })}
                      title={offer.title}
                    >
                      Due {formatDay(offer.deadlineAt, timeZone)}, {formatTime(offer.deadlineAt, timeZone)}
                      {offer.quote && <q>{offer.quote}</q>}
                    </ImportChoice>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {problem && <p className="form-error editor-wide" role="alert">{problem}</p>}
          <div className="calendar-editor-actions editor-wide">
            <button className="ghost-button" onClick={changeText} type="button">Change the text</button>
            {found.offers.length > 0
              ? <button className="primary-button" type="submit">Add to my planner</button>
              : <button className="primary-button" onClick={onClose} type="button">Close</button>}
          </div>
        </form>
      ) : (
        <form className="calendar-editor-form" onSubmit={ask}>
          <label className="editor-wide">
            Syllabus as a PDF or text file
            <input
              accept=".pdf,.txt,application/pdf,text/plain"
              className="import-file"
              disabled={waitingFor !== null}
              onChange={readFile}
              type="file"
            />
          </label>
          <label className="editor-wide">
            Text of the syllabus
            <textarea
              className="syllabus-text"
              onChange={(event) => setText(event.target.value)}
              readOnly={waitingFor !== null}
              ref={textRef}
              rows={9}
              value={text}
            />
          </label>
          <p className="import-help editor-wide">
            Your browser takes the text out of a file itself. Only what is in this field goes to the AI, so you can remove parts of it first. From a Word file, copy the text and paste it here.
          </p>
          <div className="editor-wide" role="status">
            {waitingFor && (
              <p className="import-summary">
                {waitingFor === "file" ? "Reading the file…" : "Looking for deadlines. A long syllabus can take a minute or two…"}
              </p>
            )}
          </div>
          {problem && <p className="form-error editor-wide" role="alert">{problem}</p>}
          <div className="calendar-editor-actions editor-wide">
            <button className="ghost-button" onClick={onClose} type="button">Cancel</button>
            <button className="primary-button" disabled={waitingFor !== null} type="submit">Find deadlines</button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
