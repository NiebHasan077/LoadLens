// The calendar import dialog of the built app, and the calendars that its tests bring in.

import type { OpenApp } from "./browser-app.ts";

// Tuesday, December 22, 2026, 9:07 AM in Chicago.
export const TUESDAY_MORNING = { now: "2026-12-22T15:07:00Z", start: "new" } as const;

/** One weekly class on Mondays, Wednesdays and Fridays, from this hour to the next. */
export const chemistry = (hour: string) => [
  "UID:chem@school",
  `DTSTART;TZID=America/Chicago:20260824T${hour}0000`,
  "DURATION:PT50M",
  "RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR",
  "SUMMARY:CHEM 101",
];
export const LAB = ["UID:lab@school", "DTSTART:20261224T190000Z", "DTEND:20261224T215000Z", "SUMMARY:Organic Lab"];
export const SEMINAR = ["UID:seminar@school", "DTSTART:20261224T200000Z", "DTEND:20261224T210000Z", "SUMMARY:Law seminar"];
export const GYM = ["UID:gym@home", "DTSTART:20261223T000000Z", "DTEND:20261223T010000Z", "TRANSP:TRANSPARENT", "SUMMARY:Gym with Jordan"];
export const problemSet = (date: string) =>
  ["UID:event-assignment-9", `DTSTART;VALUE=DATE:${date}`, "SUMMARY:Problem set 9 [CHEM 101]"];
export const SURVEY = ["UID:event-assignment-10", "DTSTART:20261226T180000Z", "SUMMARY:Course survey"];
export const LAB_REPORT = ["UID:event-assignment-11", "DTSTART;VALUE=DATE:20261230", "SUMMARY:Lab report"];
export const HOLIDAY = ["UID:holiday@home", "DTSTART;VALUE=DATE:20261225", "SUMMARY:Christmas Day"];
/** An entry from long before the week and one from long after it, as a file of a whole calendar has them. */
export const ORIENTATION = ["UID:orientation@school", "DTSTART:20260824T150000Z", "DTEND:20260824T160000Z", "SUMMARY:Orientation"];
export const SPRING = ["UID:spring@school", "DTSTART:20270111T150000Z", "DTEND:20270111T160000Z", "SUMMARY:Spring orientation"];
export const UNDATED = ["UID:undated@home", "SUMMARY:No date"];

/** The text of a calendar called "School" that holds these events. */
export function icsText(...events: string[][]) {
  const lines = events.flatMap((event) => ["BEGIN:VEVENT", ...event, "END:VEVENT"]);
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "X-WR-CALNAME:School", ...lines, "END:VCALENDAR", ""].join("\r\n");
}

/** The same as a file that the student chooses. */
export function icsFile(...events: string[][]) {
  return { name: "school.ics", mimeType: "text/calendar", buffer: Buffer.from(icsText(...events)) };
}

/** The Weekly Planner, and the dialog that brings a calendar into it. */
export function importScreen({ page }: OpenApp) {
  const planner = page.getByTestId("weekly-planner");
  const dialog = page.getByRole("dialog", { name: "Import a calendar" });
  const rows = (section: string) => dialog.locator("section.import-section", { has: page.getByRole("heading", { name: section, exact: true }) })
    .getByRole("listitem");
  const start = planner.getByRole("button", { name: "Import calendar", exact: true });
  return {
    planner,
    dialog,
    /** The button that opens the dialog. */
    start,
    file: dialog.getByLabel("Calendar file (.ics)"),
    summary: dialog.getByRole("status"),
    problem: dialog.getByRole("alert"),
    /** The button that takes what has a tick. Its name says whether the calendar also changes what is there. */
    add: dialog.getByRole("button", { name: /^(Add to|Update) my week$/ }),
    row: (title: string) => dialog.getByRole("checkbox", { name: title }),
    fields: (title: string) => dialog.getByRole("group", { name: `Kind and place of ${title}` }),
    block: (title: string) => planner.locator(".calendar-block", { hasText: title }),
    drafts: planner.locator(".estimate-card"),
    /** What the planner says of the last change, and the button that takes it back. */
    told: (message: string) => planner.getByRole("status").getByText(message, { exact: true }),
    undo: planner.getByRole("button", { name: "Undo", exact: true }),
    /** The rows of a section, each with its tick, once the calendar has been read. */
    async offers(section: string) {
      await rows(section).first().waitFor();
      return Promise.all((await rows(section).all()).map(async (row) => [
        await row.getByRole("checkbox").isChecked(),
        // The title, the times and a note, without the names of the fields beside them.
        (await row.locator(".import-choice > span > *").allInnerTexts()).join(" | "),
      ]));
    },
    async open() {
      await start.click();
      await dialog.waitFor();
    },
    /** Adds what has a tick in a file with these events. */
    async bringIn(...events: string[][]) {
      await this.open();
      await this.file.setInputFiles(icsFile(...events));
      await this.add.click();
      await dialog.waitFor({ state: "detached" });
    },
  };
}
