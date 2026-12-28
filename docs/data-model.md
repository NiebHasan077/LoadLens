# Data model

The scheduling domain uses TypeScript objects. D1 stores versioned JSON snapshots
of those objects so planner changes survive refreshes without coupling the
scheduling engine to database queries.

## Core identifiers and time

- All timestamps use ISO 8601 with an explicit timezone offset.
- Planning calculations use one IANA timezone, `settings.timezone`.
- The Weekly Planner shows Monday to Sunday of the week that holds
  `settings.horizonStartAt` in that timezone (`weekOf` in
  `lib/loadlens/planner-week.ts`). Study hours and Routine Instances are built
  from those dates and not stored, so a saved week keeps its own dates and
  timezone wherever it is opened.
- With nothing saved, the browser starts a week of its own
  (`lib/loadlens/starting-week.ts`): the current one, or the next one once the
  current week's study hours are over. The demo week is recognised by its fixed
  dates.
- A saved week that is over is followed by the current one
  (`newWeekAfter` in `lib/loadlens/new-week.ts`), in the saved timezone, and the
  next save puts it in the old week's place. No field says that an event
  repeats, so the `category` decides: `class` and `work` events move to the same
  weekday and local time, and any other event that is over stays behind. A
  changed meal moves to the same weekday under a new ID, and a changed commute
  only while the new week has that trip at the same local time. A task keeps
  its ID and the minutes that are left, and starts no earlier than the new week.
- `cancelled` in a week holds the events that do not take place in it, as they
  were: classes and work shifts, since only those have a week after. It is there
  only when something is cancelled. A calendar still knows them, and their IDs
  stay taken. Those that their calendar has called off have `isCalledOff` in their
  source, and the calendar does not know them: once it has one again, that is news.
- `nextWeek` in the weekly snapshot is a second week with the same fields,
  except for the drafts, which the two weeks share. It exists once the student
  has changed something in it. Its tasks are the ones that the current week has
  no time for, cut to those minutes, and whatever the student adds; its events
  are its own. When the current week is over, it takes that one's place, and
  what was left over since joins its tasks: a task that is there already gets
  the minutes of both.
- `settings` always describe the whole week. What time it is belongs to a
  replan, not to the week: `planAt` in `lib/loadlens/replan.ts` takes it as an
  argument, and nothing stores it. In a plan made midweek, each block that had
  started has an id of the form `<task id>-started-<number>`, and the plan's
  `inputFingerprint` covers those blocks too.
- `lib/loadlens/zoned-time.ts` converts between local times and instants. A
  local time that clocks repeat means its first occurrence, and one that they
  skip moves on by the skipped hour.
- Durations are stored as integer minutes.
- IDs are opaque strings and never derived from display names.

## Source reference

```ts
type SourceReference = {
  kind: "mock-university" | "mock-canvas" | "calendar" | "syllabus" | "manual";
  externalId?: string;
  externalTime?: string;
  calendarId?: string;
  isCalledOff?: true;
  label: string;
  importedAt?: string;
};
```

`externalId` is the id of the Imported Item, and `externalTime` its time in the
calendar at the import: an ISO 8601 interval for an event, or the deadline. A
later import tells by them what the calendar has changed from what the student
has. A class that is copied into a new week takes both along to its new date.
`calendarId` is a hash of the calendar's own name, by which an import knows its own
items again. It is missing when the calendar has no name, or when the week already
has items of another calendar with this name. `isCalledOff` is there only on a
cancelled event that its calendar has called off, so the copy in a new week does not
have it, nor an event that the student puts back.

Future adapter kinds can be added without changing schedule-item semantics.

## Fixed event

```ts
type FixedEvent = {
  id: string;
  title: string;
  startAt: string;
  endAt: string;
  location?: "campus" | "home" | "off-campus" | "online";
  category: "class" | "work" | "exam" | "meeting" | "personal" | "travel";
  source: SourceReference;
};
```

Recurring sample classes and Routine Templates are expanded into concrete
`FixedEvent` instances within the planning horizon before scheduling. Campus-day
routines expand only on configured campus-open weekdays; everyday routines may
also expand on weekends.

Commute Routine Instances are derived around actual campus sessions rather than
fixed morning and afternoon times. Campus commitments separated by at least two
hours form separate visits, each with an inbound and outbound commute. A meal
is a thirty-minute Routine Instance at the free half hour nearest to its usual
time: lunch at 12:15 PM, between 11:30 AM and 2 PM, and dinner at 6:30 PM,
between 5 and 9 PM. On a day whose events fill those hours the meal is left
out, and the planner says so (`missedMeals` in `lib/loadlens/routines.ts`).
A student edit creates a Routine Exception for that occurrence;
the other instances continue to follow the template. An edit or an Undo that
gives the occurrence its template's title, times, category and location again
removes the exception (`changeRoutine` in `lib/loadlens/routines.ts`).

## Flexible task

```ts
type FlexibleTask = {
  id: string;
  title: string;
  earliestStartAt: string;
  deadlineAt: string;
  estimatedMinutes: number;
  priority: "must" | "should" | "could";
  splitting:
    | { allowed: false }
    | { allowed: true; minimumBlockMinutes: number };
  preferredLocation?: "campus" | "home" | "off-campus" | "online";
  source: SourceReference;
  estimateConfirmed: boolean;
};
```

The engine rejects tasks whose estimate has not been confirmed.

## Imported item

```ts
type ImportedItem = { id: string; title: string; calendarId?: string } & (
  | { kind: "event"; seriesId: string; startAt: string; endAt: string; isFree: boolean }
  | { kind: "deadline" | "all-day"; deadlineAt: string }
);
```

`readCalendar` in `lib/loadlens/calendar-file.ts` reads these from an iCalendar
file or feed, for a stretch of days in the student's time zone:

- An event at set times is an `event`. A series gives one for each of its dates,
  as moved or without the cancelled ones.
- An event without a length, a to-do with a due date, and a Canvas assignment
  are a `deadline`. Canvas writes an assignment due at 11:59 PM as an all-day
  event on that date.
- Any other entry for whole days, or of 24 hours or more, is `all-day`. It can
  be a holiday as well as something due, so only the student can make it a
  deadline, at the end of its last day.
- The `id` stays the same each time the calendar is read: the entry's UID, with
  the date for one of a series. A UID of more than 100 characters is cut and
  ends in a hash of the whole. Once a section or a student has a date of their own,
  Canvas writes the assignment under another UID. Its `id` stays the assignment's,
  which the entry's link names, unless the calendar has that assignment twice. What
  LoadLens has kept under such a UID in the past is found by `formerIds`.
- A time is read in the zone the file names, by the browser's rules for that zone
  or by the file's own, and otherwise on the student's clock.
- Entries that make no sense are counted and passed over. Descriptions,
  locations and participants are not read.
- The days to read are the week and the year after it, where a moved entry may
  be. A series is read for five weeks after the week, since one without an end
  has a date in every week.

`lib/loadlens/calendar-import.ts` turns them into Offers for the week on screen,
and the Offers that the student takes into Fixed Events and drafts:

- The events of one title are one Offer, with a kind guessed from the title. It
  is ticked at first unless the calendar shows the time as free or something
  else takes place then.
- Deadlines are offered from now to the end of next week, and this week's are
  ticked. An all-day entry never is.
- An item is known when its `id` or its title is in the planner at the time that the
  calendar has for it (`calendar-match.ts`). What only the student has moved is known by
  its `externalTime`. If the calendar has moved it since the import, the new time is an
  Offer. A deadline with an entry of its own stands for no other of its title, so two
  that move at once each follow their own.
- What the week has from the calendar and the calendar has no longer is an Offer to
  let it leave the week (`calendar-gone.ts`): events that are still ahead, and
  deadlines with time left. An entry can also be missing because this is another
  calendar, or because the calendar covers other days. So an item counts as gone only
  in these cases:
  - The calendar has the item's series, but not on this date.
  - The calendar has an entry with the item's UID, such as a cancelled one, and covers
    the time of the item.
  - The calendar is the one that the item came from (`calendarId`), and covers its time.
    Two files can have one name, so a file must still hold half of what the week has
    from it, where a series counts once. One of two can be an invitation that both have,
    so the Offer then starts without a tick and says so. A file from Outlook has an id of
    its own (`X-WR-RELCALID`), which settles it.

  A calendar file covers the days that it says it was saved for (`X-CLIPSTART` and
  `X-CLIPEND`, from Outlook), or else the time from its first entry to its last, without
  the series. A Canvas calendar covers all that is ahead, unless it has the 1,000 entries
  that Canvas sends at most. One whose text breaks off can be trusted only about its
  series.
- What is there as a new entry is not gone: an event at the same time, or the only
  deadline of that title, which has moved. A deadline is offered without a tick when a
  new one may be the same work, because it is due at the same moment or has the name of
  a section in its title.
- A class or shift that the calendar has again in a later week, on the same weekday
  at the same time, moves to the week's `cancelled`. So does one whose calendar does not
  tell of the week after, as a file of this week alone, and one that moves to another
  week. Its new date enters the week as an event of its own, which the weeks between leave
  alone, unless the class takes place there at that time anyway. Everything else that is
  gone leaves the week for good. A class that has no date ahead takes those of this week
  that are over along, since a new week would copy them.
- When the calendar has a called-off class again, by its `id` or its title at that time, it
  is an Offer like any new event, and takes place as the student had it. One that the
  student has cancelled themselves is no news.
- The last dates of a class or shift, all of them over, start without a tick, because each
  new week would have the class again.
- For a connected Canvas calendar the weekly snapshot holds what the student has
  decided (`calendarDecisions`): which items they added, which ones they left
  out although those were ticked, and which ones they kept although the calendar has
  them no longer (`<time> kept <id>`). The next update offers such an item without a
  tick, also when it was added and then deleted, until the calendar moves it. An item
  that has left the week with its calendar is new once the calendar has it again, and one
  that has moved with it can move back. What the student keeps of a class stays kept for
  the copy in a new week. A decision is kept until a week after the time of its item, at
  most 500 of them, and a reset of the week ends it.
- An import brings a week to at most 100 events and tasks, and the planner to at
  most 100 drafts, which stays under the limits of the Coach, the AI plan and the
  saved week.
- A deadline of the calendar that is due the same day as work from elsewhere, and
  shares a word with it, may be the same work. The Offer then names that work.

## Syllabus

`lib/loadlens/syllabus.ts` turns the answer of a model about a syllabus into
Offers:

- An entry is dropped and counted when it has no title, no real day, or one more
  than a year ahead. One that is over is counted too.
- A deadline is at the end of its day unless the syllabus gives a time. An exam
  becomes "Study for ...", due when the exam starts, or at the end of the day
  before when the syllabus gives no time (`examDay` keeps the day itself).
- A time in a zone that the syllabus names, such as 11:59 PM ET, is turned into
  the student's own. `givenIn` keeps that zone for the note beside the deadline.
- The course stands in brackets after the title, as Canvas writes it, unless the
  title names it.
- The words that the model quotes are looked up in the text. The deadline has a
  tick at first when they are there and settle when it is due (`isSettled`):
  - They hold its day, as in "Oct 14" or "10/14", with no other weekday beside it.
  - They state its year. Where they state none, it is a year that the syllabus
    names, and if that leaves more than one, the one that brings the day closest
    to today (`lib/loadlens/dates-in-text.ts`).
  - The text names the time zone that the model gives, and where it gives none, the
    words hold none that it overlooked.
- What a syllabus says twice is one deadline: two entries with the same title and
  day, unless they give two times. The one that the text bears out best stays.
- Work that the planner holds under the same title and time is left out and
  counted. What may be the same under another title gets no tick. For an exam
  without a time, that is also work that is due on the day of the exam.

## Imported task draft

```ts
type ImportedTaskDraft = {
  id: string;
  title: string;
  deadlineAt?: string;
  source: SourceReference;
  estimatedMinutes?: number;
  priority?: "must" | "should" | "could";
  splitting?: FlexibleTask["splitting"];
  confirmationState: "estimate-needed" | "ready-for-confirmation";
};
```

The Canvas deadlines of the demo week, and those from a student's calendar or a
syllabus, become drafts until the student confirms the missing scheduling fields.

## Availability and preferences

```ts
type AvailabilityWindow = {
  id: string;
  startAt: string;
  endAt: string;
  preference: "allowed" | "preferred";
};

type PlanningSettings = {
  timezone: string;
  horizonStartAt: string;
  horizonEndAt: string;
  capacityReservePercent: 20;
  defaultTravelBufferMinutes: number;
  workRhythm: "early-bird" | "flexible" | "night-owl";
};
```

Meals and unavailable periods are represented by absence of availability or
explicit fixed events. `workRhythm` is a soft time-of-day preference applied
only after hard constraints, deadlines, and load distribution. Its hours count as
preferred ones, as `studyHours` in `lib/loadlens/planner-week.ts` gives them.

## Plan

```ts
type ScheduledTaskBlock = {
  id: string;
  taskId: string;
  startAt: string;
  endAt: string;
};

type UnscheduledWork = {
  taskId: string;
  remainingMinutes: number;
  reason:
    | "no-capacity-before-deadline"
    | "no-contiguous-block"
    | "hard-constraint-conflict";
};

type FeasibilityState = "feasible" | "at-risk" | "infeasible";

// One Wish as the model read it. `words` is the passage that says it, dates and
// times are local, and `dates` is null for every day.
type Wish = { words: string } & (
  | { kind: "light-day" | "free-day"; dates: string[] | null }
  | { kind: "not-before" | "not-after"; dates: string[] | null; time: string }
  | { kind: "task-time"; taskId: string; partOfDay: "morning" | "afternoon" | "evening" }
  | { kind: "other" }
);

type PlanWishes = { inWords: string; read: Wish[] };

type Plan = {
  id: string;
  status: "proposed" | "accepted";
  generatedAt: string;
  inputFingerprint: string;
  blocks: ScheduledTaskBlock[];
  unscheduled: UnscheduledWork[];
  feasibility: FeasibilityState;
  metrics: PlanMetrics;
  issues: PlanIssue[];
  wishes?: PlanWishes; // only in an AI Plan: the Wishes it was made with
};
```

## Metrics and issues

`unscheduled` lists all work that got no time in the week. The unscheduled
numbers and issues leave Waiting Work out, so what is in the list and not in the
numbers can wait (`waitingMinutes` in `lib/loadlens/later-work.ts`).

```ts
type PlanMetrics = {
  availableMinutes: number;
  reservedMinutes: number;
  scheduledMinutes: number;
  unscheduledMustMinutes: number;
  unscheduledShouldMinutes: number;
  unscheduledCouldMinutes: number;
  softPreferenceViolations: number;
  peakDailyFlexibleMinutes: number;
  dailyFlexibleLoadSpreadMinutes: number;
  dailyFlexibleAverageMinutes: number;
  activeFlexibleDays: number;
  workRhythmViolations: number;
};

type PlanIssue = {
  code:
    | "fixed-event-overlap"
    | "must-work-unscheduled"
    | "should-work-unscheduled"
    | "capacity-reserve-consumed"
    | "soft-preference-violated";
  severity: "info" | "warning" | "error";
  relatedIds: string[];
  minutes?: number;
};
```

An issue with the severity `info` is a note and has no part in the feasibility. Only
`soft-preference-violated` has it, and plans that were saved before P32 still hold that
issue as a warning.

Claude receives confirmed task facts, derived free windows and limits, the work
cut into the blocks of the Local Plan, and what the student wrote about the plan
they would like. Its returned starts become a Proposed Plan only after
deterministic validation; it has no authority to accept or silently alter a plan.
An AI Plan's `generatedAt` is the start of the rest of the week that it was made
for. The Local Plan that it took the place of is saved beside it, and the Plan
Comparison is worked out from the two.

`Daily Flexible Load` is the sum of movable scheduled-task minutes on a local
date. It excludes fixed events because the planner cannot redistribute them.
`dailyFlexibleLoadSpreadMinutes` is the difference between the highest and
lowest Daily Flexible Load across eligible dates, including zero-load dates.

A plan is stored with the metrics and issues of the moment it was made. In a
week under way the planner and the Coach use the same plan measured as of now
(`planAsOf` in `lib/loadlens/replan.ts`), which is never stored.

## Planner-state persistence

```ts
type PlannerStateRecord = {
  ownerId: string; // the owner ID of a browser or an Account; with scope, the primary key
  scope: "weekly" | "courses";
  schemaVersion: 1;
  payload: string; // serialized WeeklyPlannerSnapshot or CoursePlannerSnapshot
  updatedAt: string;
  openedAt: string; // last opened or saved, refreshed at most once a day
  savedBy: string; // the revision: the random name of the page that saved it,
  saveNumber: number; // and which of that page's saves it was
};
```

The weekly snapshot includes student-editable planning inputs, the student's
words on the plan they would like (`wishes`, for each week its own), the current
validated proposal, the Local Plan that an AI Plan took the place of (`localPlan`),
and the Accepted Plan. The course snapshot includes selected
section IDs and student-added weekly commitments. The owner is the Account that
the browser is signed in to, or else the browser itself, whose random ID is held
in an HTTP-only cookie. Reset deletes only that owner's selected scope. A
daily job deletes a snapshot nobody has opened for a year (`db/unused-rows.ts`).
A save names the owner that its page was opened for and the revision it replaces. It
is refused when the browser belongs to another owner by then, or another revision
is stored ([architecture](architecture.md#mvp-persistence)).

```ts
type CanvasLinkRecord = {
  ownerId: string; // the primary key
  link: string; // the Canvas Calendar Link, encrypted for this owner
  usedAt: string; // when the calendar was last read, refreshed at most once a day
};
```

The daily job deletes a link that nobody has used for a year, and **Disconnect**
deletes it at once.

```ts
type AccountRecord = {
  googleId: string; // the primary key: `sub` in the ID tokens that Google gives
  ownerId: string; // "account:" and a random ID, never sent to a browser
  usedAt: string; // when a browser last used it, refreshed at most once a day
};

type SignInRecord = {
  tokenHash: string; // the primary key: the SHA-256 of the token in the browser's cookie
  googleId: string; // the Account that the browser is signed in to
  usedAt: string; // refreshed at most once a day
};
```

A first sign-in moves the browser's snapshots and link to the Account by giving
them its owner ID. A snapshot that the Account has already keeps its place, and the
browser's stays where it was until the student decides. A link that the Account has
already stays too, and the browser's is deleted. **Delete account** deletes
the Account with its snapshots, its link and every Sign-in at once, and the daily
job deletes Accounts and Sign-ins that nobody has used for a year. No record holds
a name or an email address.

## Planner copy

```ts
type PlannerCopy = {
  app: "LoadLens";
  planner: "weekly" | "courses";
  schemaVersion: 1; // the version of the snapshot
  savedAt: string;
  state: WeeklyPlannerSnapshot | CoursePlannerSnapshot;
};
```

The JSON file that a student saves and loads (`lib/loadlens/planner-file.ts`). It
has at most 599,000 bytes, so what it holds still fits into a save. The reader
keeps only the fields it knows, and refuses a week that is not Monday to Sunday
in a known time zone, a next week that does not follow it, IDs that appear twice,
a plan of other tasks or another week, study blocks off the quarter hours, and
anything else that the planner could not show or plan. The link to a Canvas calendar and the Account are no part of a
snapshot, so no file holds them.

## LoadLens Coach data boundary

The Coach does not introduce a new durable record. Every request rebuilds a
minimized context from the current active planner:

```ts
type CoachContext = {
  planner: "weekly" | "courses";
  stateFingerprint: string; // the state alone, whatever the time
  currentTime?: string; // Weekly only, to the minute; absent in the demo week
  days?: Array<{ name: string; date: string }>; // Weekly only
  items: CoachContextItem[]; // stable id, display fields, and editability
  // The Verdict, sums, what is due, and for each day its load, a list and its free times
  facts: CoachFact[];
};

type CoachResponse =
  | CoachAnswer
  | CoachClarification
  | CoachChangeProposal
  | CoachLimitation
  | CoachError;
```

A `CoachChangeProposal` contains one operation on one item, the resolved item ID
and display name, its base state fingerprint, current and proposed field lists,
and impact metrics recomputed by LoadLens. The model cannot supply authoritative
impact values or mark a proposal as applied. A `CoachAnswer` names the facts and the
items that it rests on, at least one, and LoadLens writes them out below it. The
facts, fields and metrics of a response are in the words that the student reads
(`lib/loadlens/coach-words.ts`), and the `action` beside them holds the item as it is
stored. The model gets the facts of the context as data, with lengths in minutes.

The deadlines without an estimate are items too, of the kind `waiting-deadline`. A proposal
can plan one of them. Its action creates the task and keeps the deadline in `waiting`, so
that Undo lets it wait again. They are no part of the fingerprint: Apply checks instead
that this one still waits, with the same name and for the same time.

What is cancelled in the week is an item of the kind `cancelled-event`, which an answer can
cite and no proposal can change. The action that cancels an event is a deletion with the mark
`isCancellation`, since the event leaves the plan either way. The mark moves it to the week's
`cancelled`, and its Undo brings it back from there.

The following state is intentionally memory-only and disappears on refresh:

- separate Weekly and Course transcripts, each capped at twenty messages;
- draft composer text and selected conversational target;
- pending Coach Change Proposal;
- request/loading state; and
- the most recent Undo Opportunity.

Applied personal-calendar changes enter the existing Weekly or Course snapshot.
The transcript, pending preview, selected target, and Undo Opportunity never do.
The Coach changes no official Course Section, no Fixed Event from outside the planner and
no generated Scheduled Task Block. An imported class or work shift it can cancel for one
week. Of an imported Flexible Task it can change the Task Estimate, the Priority, the
preferred location and the earliest start, but not the name or the deadline, and it cannot
delete one.
