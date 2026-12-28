# System architecture

## Recommended MVP shape

Use a single TypeScript web application with a pure scheduling and validation
library plus server-only structured-model endpoints. What comes from outside, such as
a calendar or a syllabus, reaches the planning state only as offers that the student ticks.

```mermaid
flowchart LR
    A["Demo week: made-up classes and Canvas deadlines"] --> E["Planning state"]
    S["Canvas calendar link or calendar file"] --> T["Offers that the student ticks"]
    U["Text of a syllabus"] --> V["Server-only AI syllabus reader"]
    V -->|"Deadlines checked against the text"| T
    T --> E
    C["Student input"] --> E
    E --> F["Local plan, required blocks, and legal starts"]
    F --> G["Server-only AI placements"]
    G --> H["Deterministic schedule validator"]
    F --> I["Proposed plan, heatmap, and review"]
    H --> I
    I --> W["Plan Comparison: what the AI plan moved"]
    E <--> L["D1 planner-state snapshots"]
    J["Server-only AI task parser"] --> K["Editable task draft"]
    K --> E
    E --> M["Minimized active-planner Coach context"]
    N["Temporary planner-specific Coach session"] --> O["Server-only Coach route"]
    M --> O
    O --> P["Schema-constrained model intent"]
    P --> Q["Local parser, permission check, and cloned-state impact"]
    Q --> R["One-item preview"]
    R -->|"Student applies"| E
```

## Suggested implementation boundaries

### UI layer

- Collects and confirms student input
- Displays source labels, heatmap, feasibility, and unscheduled work
- Requires explicit acceptance of generated plans
- Calls only LoadLens server routes; provider keys never reach the browser

### Application layer

- Turns a calendar or a syllabus into offers for the student to tick
- Validates task drafts
- Creates planning-engine inputs
- Maintains proposed and accepted plan state separately

### Scheduling and validation engine

- Pure deterministic TypeScript with no network or LLM dependency
- Accepts normalized events, tasks, preferences, and horizon
- Produces the Local Plan plus immutable required block definitions
- Optimizes Daily Flexible Load before applying Work Rhythm preferences
- Enumerates legal start timestamps for every required block
- Validates model-generated blocks and measures their plan itself before display
- Measures a plan against the student's Wishes (`lib/loadlens/wishes.ts`), and looks
  for one that comes nearer to them than an AI Plan (`lib/loadlens/nearest-plan.ts`)
- Compares an AI Plan with the Local Plan that it took the place of and says what
  moved and why (`lib/loadlens/plan-comparison.ts`)
- Produces an identical Local Plan for identical input

### Server-side AI gateway

- Runs only on the server
- Is one interface, `lib/server/structured-provider.ts`, with a Claude adapter
  and an OpenRouter adapter behind it. The build stops when a file for the
  browser imports it, or any other server code (`build/server-only.ts`)
- Calls the provider that `AI_PROVIDER` names. Claude is the default, through
  the official SDK, with `claude-opus-5-5`. A key that is present never
  selects a provider by itself.
- Can use a second provider, named by `AI_FALLBACK_PROVIDER`, only after the
  first was rate limited, overloaded or timed out (status 408, 429, 503, 504 or
  529). It is off by default. A provider that is down is not too busy, and the AI
  Notice speaks of no other case. A validation failure, a refusal or a truncated
  answer never goes to the other provider. When the fallback fails too, the log
  names it, and the route reports the first provider's failure.
- Reads all of these settings in one place, `lib/server/ai-provider.ts`. A wrong
  fallback leaves the first provider as it is, a wrong model name turns off what
  would use it, and a wrong effort or limit leaves the default. A name must have the
  form of its provider's models, `claude-...` or `maker/model`: a key that is put
  there by mistake goes neither to the provider nor into the log (Q12). After each start
  the server's log names every such setting, without its value
  (`lib/server/ai-settings-report.ts`).
- Sets effort and output limit per route in `lib/server/ai-route-settings.ts`.
  On Claude the Coach and the task draft run at low effort, and a syllabus and
  schedule generation at medium.
- Tells a refusal and a truncated answer apart from other output failures. A
  truncated Claude answer gets one larger retry inside the same time budget.
- Writes one `ai_call` line per model request to the server log, and one
  `ai_plan` line per AI Plan a student asked for, with counts, names and timings
  only
- Requests structured JSON for task parsing and schedule generation
- Marks each route's fixed system prompt for the prompt cache; the student's
  data follows it in the user message, so the shared prefix can be reused
- Sends the week or course draft that a Coach chat is about before the question,
  with a cache marker of its own. Nothing in it changes until the plan does or a
  quarter of an hour has passed, so for five minutes after each question Claude
  reads it for a twentieth of the price. To keep it costs a quarter more the
  first time, which one more question in five makes up for. The time, which
  changes every minute, stands beside the question
- Receives confirmed task data, derived free windows, daily limits, exact block
  durations, legal start choices, and what the student wishes for
- Validates structured output before returning it to the UI
- Defines each output contract once, with the builders in
  `lib/loadlens/contract.ts`: one definition yields the output format sent to
  the provider, the TypeScript type and the shape check, whose errors name a
  path and never a value. Range, length and cross-field checks stay in each
  contract's own validation. The task draft contract, its request context, the
  syllabus, the schedule and the Coach contract use it. The Coach route accepts
  only the envelope the model sends; tests and evaluation fixtures write the
  readable branch form and turn it into the envelope with
  `tests/helpers/coach-envelope.ts`.
- Must not receive or emit an instruction that directly accepts a plan

The implemented gateway uses four POST-only server routes. Their legacy
`/api/claude/*` names are retained for prototype compatibility; model selection
is provider-neutral and configured through the server environment:

- `/api/claude/task-draft` receives student task text plus the current planning
  horizon. The model also gets the dates of the next seven days, and the current time
  in the student's time zone, except for the demo week. Structured output is validated
  and unsupported fields are nulled before the browser receives an editable draft.
  Of a deadline, the model reports the day, and an hour only when the student says one.
  Otherwise `lib/loadlens/task-deadline.ts` chooses it from what they do say, such as
  8 AM for "before Thursday morning", and the form says so.
- `/api/claude/syllabus` receives the text of a syllabus and the student's time
  zone, and gives the model that text and today's date. The model quotes the
  words behind each deadline, and names the time zone where the syllabus does.
  The code drops what has no real day in the coming year, turns each time into the
  student's zone, looks the quoted words up in the text, and tells the browser
  whether they are there and settle when the work is due
  (`lib/loadlens/syllabus.ts`).
- `/api/claude/plan-proposal` receives normalized scheduling input and what the
  student wrote about the plan they would like. It builds exact required blocks
  and the legal starts of each block, then asks the model for the Wishes in those
  words and one start per block. The server derives block end times and
  validates the full result, including the Wishes, peak daily flexible load and
  daily-load spread. A plan that fails a check is sent back with the reason, up to
  twice. A failure changes nothing on the student's calendar.
- `/api/claude/coach` receives one bounded request plus only the active
  planner state. The server normalizes a minimized Coach context, calls the
  independently configured Coach model once, validates the strict response,
  and enriches one-item proposals with deterministic before/after impact. It
  never applies the proposal and never retries with a larger model.

The Coach uses a provider-compatible complete response envelope. The server
immediately normalizes that envelope into the stricter local
Answer, Clarification, Change Proposal, or Limitation branch. Error is always
server-generated. This provider accommodation does not relax local exact-key,
enum, range, permission, or one-target validation.

All routes use schema-constrained output, one time budget per request
(30 seconds for the Coach and the task draft, 120 seconds for a syllabus or a
schedule, with every attempt and the fallback given only what is left),
`Cache-Control: no-store`, server-side environment variables, and a way on
without a model when the AI provider is unavailable. The browser cannot
invoke Claude, OpenRouter or another provider directly.

The page waits five seconds longer than the route's time budget, for the whole
answer (`lib/loadlens/fetch-json.ts`), and ends a request that nobody waits for any
more: the week has changed, the dialog that asked is closed, the student pressed
**Stop** or turned AI off, also in another tab (`app/ask-ai.ts`). The route then ends
the model call that is running and starts no other.

An AI Plan is meant to be ready within 20 seconds (`AI_PLAN_TARGET_MS`). The
`ai_plan` line in the server log says how each request went: `outcome` (`ready`,
`failed` or `cancelled`), `durationMs` over all attempts, `isOnTarget`, `attempts`,
and `rejections`, a code for each plan that was turned down. In Workers Logs,
filter on `event = "ai_plan"` and look at the share with `isOnTarget` and at the
codes that come up most.

The AI routes refuse, with status 403, a request whose `Origin` is not the
app's own, so another site cannot make its visitors' browsers spend the AI
budget. Every route that takes a body reads at most a measured number of bytes
of it (`REQUEST_BODY_LIMITS` in `lib/server/request-guards.ts`) and answers
413 past that, without reading the rest, or 400 when the upload breaks off. The
Coach and schedule routes answer 400 to a planning horizon of more than seven
days (`isWithinAWeek` in `lib/loadlens/planner-week.ts`): they go through each
quarter hour of it before they check any limit below, so a tiny request for five
years of planning would cost seconds of CPU time.

An AI request names, in the header `x-loadlens-ai-notice`, the AI Notice that
the student agreed to. The text and its version are in
`lib/loadlens/ai-notice.ts`; the notice's name also holds the providers that
receive the data, first the one that answers and then its fallback. The page asks
before it sends anything (`app/AiConsent.tsx`), and `consentRefusal`
(`lib/server/ai-consent.ts`) answers 403 to a request that names no notice or an
older one, before anything below is counted. The page gets the providers' names
from the server when it is drawn, never their keys. A test lists every field that
each route sends to a model, so that a new one makes someone read the notice.

Each AI request also counts against a daily allowance per anonymous browser,
kept in D1 (`ai_usage`, one row per owner and UTC day, 30 requests by default,
set with `AI_DAILY_REQUESTS_PER_OWNER`). A route counts the request just before
its first model call and refuses with status 429 once the day's allowance is
used. When the allowance cannot be checked, the route refuses rather than let
the request through uncounted. The local planner never needs it.

Before the allowance, each AI request also counts against a rate limit per
client address and UTC minute, kept in D1 (`ai_rate`, one row per address, 10
requests by default, set with `AI_REQUESTS_PER_MINUTE_PER_ADDRESS`). The
address is Cloudflare's `CF-Connecting-IP`, and an IPv6 client counts by its
/64 network. A burst past the limit gets status 429 for the rest of the minute
and does not use up the browser's allowance. Fetching a Canvas calendar has a
limit of its own in the same table, 30 a minute per address, in rows whose key
begins with `calendar`.

After the allowance comes a daily cap per client address, kept in D1
(`ai_address_day`, one row per address reused each day; 20 requests by default,
set with `AI_DAILY_REQUESTS_PER_ADDRESS`). The address is the one the rate limit
counts by. Past the cap the address gets status 429 until midnight UTC, so one
place cannot use up the day's requests for everyone. With the defaults, a
browser that stays on one network meets this cap before its own allowance;
the allowance binds a browser that moves between networks. The cap comes
after the allowance so that a browser past its own allowance cannot use up
the day for others on its network.

Last comes the whole app's daily budget, kept in D1
(`ai_budget`, one row per UTC day, 50 requests by default, set with
`AI_DAILY_REQUESTS_TOTAL`). It is what caps the provider bill, since a script
can drop its cookie and spread its requests over addresses. Once it is used,
every AI request gets status 503 until midnight UTC. It counts only requests
the narrower limits let through, so those refusals cannot use it up. The
consent and these four checks run through `admitAiRequest`
(`lib/server/ai-admission.ts`). It asks and counts nothing when no AI provider is
configured, and the four checks fail closed the same way.

A limit of 0 turns the AI off, as if there were no key. The counts of earlier days are
of no use, and most of them name a network address or a browser. So the daily job
deletes them, as the owner chose (W7).

### Source adapters

Each source returns normalized imported items and source metadata:

- A calendar file, which the browser reads by itself: `calendar-file.ts` finds
  the items, `calendar-match.ts` which of them the week has, `calendar-gone.ts` what
  the week has and the calendar no longer, and `calendar-import.ts` offers to the
  student what is new, has moved or is gone. `calendar-decisions.ts` remembers what they
  decided. All are in `lib/loadlens`. The server sees only what the student has added to
  the week.
- The student's Canvas calendar, behind the private link that Canvas shows under
  Calendar Feed. Canvas lets no page of another site read it, so
  `/api/canvas-feed` (`lib/server/canvas-feed.ts`) fetches it and passes it on,
  and the browser reads it as it reads a file. The link arrives once, when the
  student connects the calendar, and D1 keeps it encrypted (P25, see
  [Security boundaries](#security-boundaries)). From then on the browser only
  asks for the calendar: each time the student opens the import, and once a day
  by itself while their own current week is on screen (the Daily Look, in
  `app/weekly-planner/useCanvasCalendar.ts`). What a look finds is shown on a
  card, and nothing enters the week without the student.
- The text of a syllabus, which the student pastes or takes from a file. The
  browser reads a PDF itself with Mozilla's pdf.js. That loads only when a
  student chooses a PDF (`app/weekly-planner/syllabus-file.ts`). Only the text
  goes to the server, which keeps nothing of it.
- The mock university and Canvas records of the demo week.
- Planned: Canvas OAuth after institutional approval, and a university schedule
  when a supported source exists.

## MVP persistence

Use Cloudflare D1 for two versioned JSON snapshots per student:

- `weekly` stores edited fixed events, Routine Exceptions, confirmed tasks,
  outstanding drafts, Work Rhythm, the student's words on the plan they would
  like, the displayed Proposed Plan, the Accepted Plan, and what the student has
  decided about items of their Canvas calendar.
- `courses` stores selected section IDs and weekly commitments.

What is saved belongs to an owner ID (`lib/server/owner.ts`): that of the Account
which the browser is signed in to ([Accounts](#accounts)), or that of the browser
itself. A browser's ID is random and stands in an opaque HTTP-only cookie, which
the AI routes use for the daily allowance too. On https every cookie has a name
like `__Host-loadlens_owner`, which no other site can set, and the planner-state
route renews the one that counts for a year on each visit. The browser does not
hold the schedule as its source of truth. The API debounces
client writes, rejects oversized records, and exposes an explicit per-planner
reset. This is intentionally a snapshot store rather than a full relational
calendar model.

Each snapshot is one row of `planner_states`, keyed by the owner ID and the
planner (`owner_id`, `scope`). Opening or saving it sets `opened_at`, at most
once a day for opening. A snapshot nobody opens for a year is deleted, as the
owner chose (T10): once a day a Cron Trigger (`wrangler.jsonc`) runs the
scheduled handler in `worker/index.ts`, which deletes up to 2,000 such rows a
run (`db/unused-rows.ts`) and logs how many. It waits a day past the year,
because the open mark can lag by up to a day, so it never deletes a snapshot
opened within the last year. The weekly snapshot loads on every visit, the
course snapshot only when the Course Planner is shown, so each has its own
year. `opened_at` has no index: the job reads the table once a day, while an
index would add a D1 row write to every save.

The link to a connected Canvas calendar is a row of its own, in `canvas_links`,
one for each owner (P25). Reading the calendar sets `used_at`, at most once a
day, and the same job deletes a link that nobody has used for a year. It is no
part of a snapshot, so neither the browser nor a Planner Copy ever holds it.

Every open page holds its own copy of a snapshot, so a page left open must not
save its old copy over newer work (P16). Each save carries a revision, which is
the page's random name and its count of saves, and names the stored revision it
replaces. `db/planner-state.ts` changes the row, in one statement, only when it
holds that revision or an earlier save of the same page; anything else is
answered with 409. The second case covers a save whose answer was lost. A reset
follows the same rule, except after a failed load, when the page knows of no
revision and deletes what is there. On a 409 the page is outdated: it saves
nothing more and offers to load the newer snapshot. The page's side is
`lib/loadlens/planner-store.ts`. It saves only what differs from the stored
snapshot, so a tab that only looks never outdates another. Two browsers that are
signed in to one Account follow the same rule. A save and a reset also say whose
planner the page has loaded, by a mark that the server gives with each load, part
of a hash of the owner ID. A request that is sent while the browser signs in or out
cannot reach the other owner then, also when that one has nothing stored.

A new browser gets its owner cookie with the answer to its first load, so the loads
of a page run one after the other: two at once would make it two owners (P27). A
save from a browser that still has no cookie is refused with 400 instead of 409. It
keeps none, so nobody would find again what it saves, and nothing newer is saved.

A snapshot that this version of LoadLens cannot read, because another version saved
it or it lacks what a snapshot has, counts as one that did not load (Q5). It stays
stored, the page saves nothing over it, and only a reset deletes it. A student
chooses between the plan of their Account and the one that this browser kept only
while the page shows the Account's, so not after a failed load or when it is
outdated (Q12).

A page saves 350 ms after the last change, and at once when the student leaves the
planner or the page goes out of view, which is also the last thing that a closing
page hears of (P26). That request outlives the page. Browsers allow 64 KiB for it,
so a larger snapshot goes in an ordinary one, which arrives as long as the page
stays open. When the page is in view again, or the network is back, it sends again
what has failed. If nothing is left to save it reads the stored revision, and says
at once when it is outdated. A planner that is closed keeps what did not reach the
server until it opens again, and then shows it and sends it once more. The forms of
the account end what the page can save, so they wait for `saveAll` first (P27). It
returns the planners with changes that are still not saved, and the forms ask before
those are lost (Q12).

The weekly snapshot holds up to two weeks (P14): the current one and, in
`nextWeek`, the one after it, once the student has changed something in it. One
snapshot means one save and one revision, so work that moves from one week to
the other cannot be lost or doubled between two saves. `weekAhead` in
`lib/loadlens/new-week.ts` works out what next week holds, with the same code
that starts a new week after an old one, and `savedWithNext` what to save while
it is on screen: the stored snapshot itself until something changes. The two
weeks have their own tasks and plans, so a change in one replans the other only
when it brings a class or work shift into the current week or deletes one there. For
a next week that is planned already `withSameRepeats` does the same: it adds the
class, unless next week holds the same one (Q8), or takes it out (E3) once nothing of
the current week stands for it any more (E11). A task that
goes on into next week has one ID in both, each with its part of the minutes, and so
has a class. Drafts have no estimate and are in no plan, so both weeks show one list
of them.

What does not take place in one week stands in its `cancelled` list beside the
events (E3). The plan never sees it, the planner lists it, and the week after takes
its classes and work shifts from both lists.

When a week takes the place of one that is over, the snapshot also keeps the
`handover`, the titles of what came along and what stayed behind, until the student
closes the card that shows them (Q8). The ended week is gone by then, so they could
not be found again. For the same reason `doneWork` in it holds the tasks whose planned
time counts as done, each with those minutes: they are all that is left of work that
the student did not do, and `withWorkBack` brings it into the new week (E2). While the
card is open, each further change of weeks takes them along (E11).

A student can keep a Planner Copy (P7): both planners put what they save in a
file and load it again, in the same browser or another one. The browser writes
and reads the file by itself (`app/PlannerCopy.tsx`), and a loaded copy is saved
like any other change, so it takes the place of the stored snapshot. What a file
holds is shown again on every visit and may be damaged or made by hand, so
`lib/loadlens/planner-file.ts` builds the snapshot anew from checked values and
refuses the whole file for one that the planner could not show or plan. It uses
the parsers of the Coach route (`lib/loadlens/planner-items.ts`) for events,
tasks and plans. The stored snapshots get no such check: a browser can read
only the ones that LoadLens saved for it.

Which planner is on screen is not part of a snapshot. Each tab keeps it in
`sessionStorage`, and a new tab opens on the last one shown, from
`localStorage` (`app/useWorkspaceView.ts`). Four more things belong to the
browser and not to the student's work, and go through `app/browser-value.ts`: the
AI Notice that the student agreed to, the last Daily Look, the week whose Setup
Guide is open, and whom the browser is signed in as. When the last one changes, the
page forgets the others, since the next student may be someone else; only the AI
Consent of a student who signs in for the first time stays. In a browser that keeps
nothing for the site they last until the page is left.

Every table, the planner snapshots and the AI limit counts alike, comes from
the migrations in `drizzle/`, which `pnpm db:generate` writes from
`db/schema.ts`. The app never creates a table. When one is missing, the request
fails with the usual plain error and the server log names the table and the
command that applies the migrations (`db/storage-error.ts`).

The app reaches D1 one way: prepared statements written in SQL, in the modules
of `db/` and in `lib/server/ai-limits.ts`. Drizzle is only the tool
that writes the migrations from `db/schema.ts`; no runtime code uses its
client (T3). The limit counts depend on single conditional upserts with
`RETURNING`, which read most plainly as SQL, and the Worker stays smaller.

### Accounts

A student can sign in with Google to have their plans in every browser they use
(P12, [ADR 0008](./adr/0008-let-google-say-who-a-student-is.md)). Without
`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` nothing on the page speaks of it.

The page's forms go to `/api/account` (`lib/server/account.ts`), which does what
one asks for and sends the browser on: to Google, or back to the page, where
`?failed=` names what LoadLens could not do. Google sends the browser to
`/api/account/callback` with a code, and `lib/server/google.ts` exchanges the code
for an ID token, which names the Google account. That costs a request to Google,
so an address can do it 30 times a minute, in rows of `ai_rate` whose key begins
with `sign-in`.

`accounts` has a row for each Google account, with a random owner ID. Its colon
keeps it apart from the IDs in owner cookies, so no cookie can name an Account.
`sign_ins` has a row for each signed-in browser. Every request for saved data
reads the two together, one row more than for a browser without a Sign-in, and
sets `used_at` in both, at most once a day. The daily job deletes rows that nobody
has used for a year.

A sign-in leads to `/api/account/arrived`, where the server moves what the browser
had saved, and from there to the page. That request carries the new cookie, so the
sign-in has reached the browser. Moved any earlier, the plans of a browser that never
got the answer would be gone from it (P27). Each plan moves unless the Account has
one of its own. Whatever stays, also because moving it failed, waits in the browser,
and the page offers to use it or to delete it. The Canvas link moves in the same way,
but the browser's is deleted when the Account has one, because no page would show a
second. Signing out changes nothing in the Account, and the browser is as if it were
new, with a plan that it kept if there is one.

The page loads anew after every form, and learns when it opens which account is open.
A tab that finds that the browser's account has changed loads itself again.

### The page and the worker

The page is a file. While LoadLens is built, `build/first-page.ts` draws the screen
that everybody sees first into `index.html`, and `app/main.tsx` takes over from it in
the browser. [ADR 0009](adr/0009-serve-the-page-as-a-file.md) has the reasons.

Cloudflare serves the page and its files without the worker, and `404.html` for every
other address. Only what begins with `/api/` goes to the worker, by `run_worker_first`
in `wrangler.jsonc`, also when a browser opens such an address, as it does on its way
back from Google. `worker/api.ts` answers with the file at that path in `app/api/`.

`build/headers.ts` writes the headers of these files into `_headers`. The browser may
not keep the page, because with the Back button it would show the week of an account
that the student has just signed out of. The names of the other built files change with
their content, so the browser keeps them for a year. Each has a rule of its own: a rule
for their folder would also be for a file that is not there, and a browser that asked
for a new version's file too early would keep that answer for a year.

### How a version gets online

`pnpm release` builds LoadLens and puts it online (`scripts/release.ts`). GitHub does the
same for each push to `main` that has passed all checks, as long as `main` has no newer
version (`.github/workflows/ci.yml`). Cloudflare takes up to a minute until each of its
places gives out a new version, and a browser may get the page from one place and ask
another for its files. So `scripts/put-online.ts` goes in this order:

1. The migrations of the database.
2. The new worker and the new files, beside the page that is online.
3. The new page, once the new files have come from everywhere for a minute.

After each deployment it asks the site for the page, for the files that this page and the
new one need, and for two answers for which the worker reads its settings and the
database. When something stays wrong, or somebody stops the command, the version from
before comes back, and the command fails. That version does not have the new files. So
when the third step fails, some visitors can get the new page without its files for a
minute.

A page that somebody has open asks for more of its files later, as for the one that reads
a PDF. So the site keeps the files of older versions for a month. It names all of its
files in `files.json`, from where the next release takes them over. A site without that
list, such as one that was deployed by hand, gets the new version in one step.

Every change has to respect that two versions meet:

- A page of the version before works with the new worker. It is online beside it for a
  minute, and stays open in some browsers for longer.
- The worker of the version before works with the migrated database, until the new one is
  there and again when that is taken back. So a table or a column goes one release later
  than the code that used it.

### What the page asks when it opens

While the planner on screen loads, the page asks
`GET /api/opening` (`app/Opening.tsx`) for what only the server knows: whether a
student can sign in, the address of the account that is open, the plans that the
browser has kept beside it (`accountState`), and which AI providers there are. The
planner opens once both answers are there, so that nothing about the account or the AI
changes under the student's hands. Only the planner's load makes a new browser an
owner. Two answers that set its cookie would make it two.

A planner opens without that answer too, after ten seconds at the latest. It then says
nothing of accounts, and shows no AI Notice. The browser may remember that a student
agreed to the notice, but the page cannot know whether that was the one who uses it now.
So its AI requests name no notice (`noticeToName`), and the server refuses them and asks
the student to reload the page.

## Security boundaries

- Never prefix a provider key with a browser-exposed environment convention.
- Never place a real key in fixtures, screenshots, logs, or client bundles.
- Treat a Canvas Calendar Link as a secret, because whoever has it can read the
  student's calendar. It arrives in the body of a POST, since the address of a
  request can end up in a log, and no answer or log line repeats it. The server
  follows it only over https to a Canvas calendar on a public host, also after a
  redirect, so the route reaches nothing else. `wrangler.jsonc` keeps traces off,
  because a trace holds the address of every fetch.
- Keep in Cloudflare's logs only what LoadLens writes there itself. The log of an
  invocation would add the headers of every request, the visitor's IP address among
  them, so `wrangler.jsonc` turns it off.
- Send the security headers with every answer: no other site can show LoadLens in a
  frame, a browser guesses no content type and comes back over HTTPS only, and other
  sites do not learn where their visitor comes from. The worker adds them to its own
  answers (`lib/server/security-headers.ts`), and the build gives them to the files that
  Cloudflare serves without it (`build/headers.ts`).
- Let the page load, run and talk to nothing but LoadLens. The Content-Security-Policy
  among these headers says so, with one exception, the form that leads to Google's
  sign-in. A script that gets into the page through a hole does not run then, and
  nothing in the page can send a student's week to another site. So the page has no
  inline script or style, and whoever wants to add something from another site, such as
  a font or a counter of visits, has to name that site there.
- Build LoadLens from packages without a known serious hole. GitHub compares those that
  go online with the known holes once a week (`.github/workflows/weekly-audit.yml`), and
  writes to the owner when the run fails. `pnpm audit` lists the holes of the build tools
  too, and `pnpm audit --fix update` brings in the versions that close them. GitHub ends
  a schedule after 60 days without a change in the repository, and says so before.
- Keep that link in D1 only encrypted (`lib/server/canvas-link-key.ts`):
  AES-256-GCM under the Worker secret `CANVAS_LINK_KEY`, with the owner's ID as
  additional data. A copy of the database alone opens no calendar, and a row
  copied to another owner opens nothing. Whoever has the database and the key can
  read every connected calendar, which the owner accepted for the Daily Look
  (P25). A new key is the way to end all links at once: the kept ones no longer
  open, and students connect again. D1 can restore a deleted row for seven days
  on Workers Free (Time Travel), still encrypted.
- Sign a browser in only when it comes back from Google with the state that this
  browser took along, in a cookie of 10 minutes. Otherwise a link could sign a
  student in to somebody else's account, who would then see what they plan. Take an
  ID token only from Google's own answer to the server, and only when it is meant
  for this client and this sign-in and has not expired.
- Keep the ID of a Google account without a name or an address, and a Sign-in only
  as a hash. Whoever has a copy of the database can read the plans in it, and
  cannot sign in as anyone. The log gets a reason code when a sign-in fails.
- Refuse the account's forms from another site, like the AI requests.
- Send a model nothing before the student has agreed to the current AI Notice.
- Treat a syllabus as untrusted text. The model that reads it has no tools and
  can only return a list of deadlines, and each one waits for the student's tick.
- Treat what the student wishes for as data. The model that reads it can only
  return readings and starts. LoadLens checks both, and shows each reading.
- Send the model only confirmed tasks and the derived scheduling context required
  for the requested operation; omit fixed-event titles from the plan payload.
- Do not send entire Canvas descriptions by default.

## Failure behavior

- AI provider unavailable: allow structured manual task entry, and keep the plan that is on screen.
- No AI Consent, or one to an older AI Notice: refuse before any model call or count, ask for a reload, which shows today's notice, and keep the local planner.
- Daily AI allowance used: refuse before any model call, say when AI comes back, and keep the local planner.
- AI turned off while a request is on its way: end the request, say so where the student asked, and change nothing.
- Too many AI requests from one address: refuse before any model call until the next minute, and keep the local planner.
- One address's daily AI requests used: refuse that address before any model call until midnight UTC, say so, and keep the local planner.
- The whole app's daily AI budget used: refuse every AI request before any model call until midnight UTC, say so, and keep the local planner.
- Malformed model output: reject it and keep the editable draft or the plan that is on screen.
- An AI Plan that fails, or an answer to a request the student has since changed: drop it. An AI Plan from before stays too.
- Any error: the browser gets a plain message and a code. The detail, such as the validator's reason or a storage error, goes to the server log only. Of an error that nobody foresaw, the log gets its kind and its place in the code, since its message could hold what a student wrote.
- Canvas refuses the link or does not answer: say which of the two it is, connect nothing new, and leave the calendar file as another way in. A Daily Look that fails shows nothing, and the next visit looks again.
- No `CANVAS_LINK_KEY`, or a value that is no key: connect no calendar, and offer calendar files only.
- Google refuses, does not answer, or names no account: say that signing in failed, leave everything as it was, and offer the button again. Cancel at Google says nothing.
- The Account of a signed-in browser cannot be read: load no plan and save none, as when storage fails, and do not show the browser's own plan in its place.
- A Sign-in that has ended elsewhere: go on as a browser without one. A save of the Account's week from a page that is still open is refused as outdated.
- A browser that keeps no cookies: show the planners, save nothing, and say so at the first change.
- A syllabus file that is too large, no text, or a scan without any: say which, and leave pasting the text as the way in.
- A deadline whose quoted words are not in the syllabus, or do not settle its day, its year or its time zone: offer it without a tick, and say so.
- Imported item lacks duration: place it in Estimate Needed; do not schedule it.
- Impossible plan: preserve unscheduled work and explain the blocking reason.
- Input changes: generate a new proposed plan without mutating the accepted plan.

## LoadLens Coach boundary

The server-only, schema-constrained conversational intent route never becomes a
direct state-mutation path. The model returns one bounded response or one-item
intent; deterministic code resolves permissions, previews the action against a
cloned active-planner state, and calculates its impact. Both planners recheck
the current state fingerprint immediately before an explicitly confirmed Apply
and preserve the inverse action for one Undo. Weekly changes trigger a new plan
proposal; Course changes update only personal weekly commitments and flow into
the existing course snapshot. Official section meetings remain read-only. The
shared drawer (`app/LoadLensCoach.tsx`, with its parts in `app/coach/`) and
separate twenty-message Coach Sessions remain client-memory-only and are
excluded from D1 snapshots.

Applying a proposal is a browser-to-application action, not a model action. The
planner first rebuilds the current authoritative context, compares its
fingerprint with the proposal fingerprint, applies the validated operation, and
uses the existing persistence route. The route reads the state exactly as sent,
spaces included, because the two fingerprints must be of the same state. Cancel discards the preview, and Undo uses
the deterministic inverse operation held only in memory.

The session holds the one question that it waits for (`request` in
`lib/loadlens/coach-session.ts`), so the wait outlives a closed drawer and a look
at the other planner, and an answer to any other question is dropped. Stop and New
conversation abort the request, which ends the model call on the server like every
cancelled AI request. The reply is not streamed: it is one checked response, whose
facts and proposal LoadLens has to validate before any of it is shown. LoadLens also
writes them out for the student (`lib/loadlens/coach-words.ts`), with the words of the
planner's forms and the times of the week's zone. The model gets the same facts as data.

An answer of the model is one or two sentences and what they rest on: the IDs of facts,
and of items of the calendar. `lib/loadlens/coach-answer.ts` writes the rows below it. A
fact gives a number or the list of a day, an item gives when it takes place, and a task
all of its planned work, its Unscheduled Work and its deadline. So every number and time
in an answer comes from LoadLens. An ID that the planner does not have makes the answer
invalid. The rows are right whatever the sentence says, so a sentence with a number of its
own, or with a day that no row shows, gives way to a plain one, and the server's log says
so. The same holds for one that calls a time free when no row has all of that day: next to
a cancelled shift, planned work can have its time by now. The context has every time on
the student's clock. In UTC, the evening is the next day. The facts about a day have its
date, because the Coach sees one week at a time: on a Sunday, "tomorrow" is not the Monday
that it knows.

The planner and the Coach read one Verdict on a week, that of `lib/loadlens/verdict.ts`. A
request brings the deadlines without a Task Estimate along, because they are in no plan.
Three facts list what is due: next, until the end of the week, and after it.

A Task Estimate that the student gives in the chat makes a task of such a deadline, the
same as the planner's own form makes (`lib/loadlens/estimate.ts`). The number has to be the
student's. `lib/loadlens/said-length.ts` reads the lengths in what they wrote, in English,
and `lib/loadlens/coach-estimate.ts` compares the model's number with them. The model
understands the words around a number better, so that file leaves out only what is clearly
something else, such as a time of day or work that is done. It adds up the lengths of parts,
and it counts "an hour more" from the length so far, until the week has the change. When the
model's number is none of them, up to a quarter hour, the Coach asks for the hours, whatever
the model proposes. A new length for a task that is there passes the same check. A new task
with the name and the day of a deadline that waits is taken for its estimate, so that the
deadline does not wait on beside it, and keeps the deadline of its calendar. The request has the source of a deadline, which the task keeps and the model
does not get. A page that is older than this sends none, and its Coach refers to the
planner's form. The student can change what they have said of such work in the chat as well.
When LoadLens chose how the work is split, a new length gets the splitting that suits it.
Its name and its deadline stay as its calendar has them, and the Coach cannot delete it
(`changesWhatIsImported` in `coach-actions.ts`). It says that the student can, in the planner.

Whether a class or a work shift takes place this time is the student's to say too, wherever
it comes from (`canBeCancelled` in `new-week.ts`). So the Coach can `cancel` as well as
`delete`. The model chooses between the two by what the student wrote, and the card says what
comes of it. Only a class or a shift has a week after it to come back in, so a model that
cancels anything else deletes it, with the checks of a deletion and with a sentence of
LoadLens's own. A new event at the time of a cancelled one with its name is refused, since
the week after would have both. Whatever else the student wants of a cancelled one, the Coach
says that they put it back in the planner first. The context says which events can be cancelled (`canCancel`)
and has the cancelled ones as items of their own. A page that is older than this sends no
list of them, so its student is asked to reload it. The Course Planner has one week for the
whole semester, so nothing in it can be cancelled for one week.

Selected-item context is advisory rather than authoritative. At drawer open and
again immediately before a request, the planner reconciles the remembered item
ID and kind against the newly rebuilt context. A surviving item refreshes its
display name; a missing or mismatched item clears the selection so an ambiguous
pronoun becomes a Clarification instead of an invalid request. Apply and Undo
perform the same synchronization from their validated action results.

Contextual planning cards are a separate deterministic presentation layer. A
pure selector maps the already-normalized Weekly or Course Coach facts to one
card and one suggested prompt. Rendering and opening a card dispatch only local
session actions; neither path calls the Coach route. The card has no authority
to mutate planner state.

See [ADR 0004](./adr/0004-require-confirmed-one-item-coach-actions.md) and the
[detailed implementation and testing plan](./loadlens-coach-implementation-plan.md).
Operational demonstration and recovery steps are recorded in the
[demo handoff](./demo-handoff.md).
