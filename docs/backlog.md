# LoadLens backlog

This file is the ordered list of work for the development loop described in
`CLAUDE.md`. The loop takes the first item that is not done, parked or waiting
at a gate.

## How to read it

| Status | Meaning |
| --- | --- |
| done | Kept and committed. The commit is named, or its subject starts with the item id. |
| todo | Ready to start when its turn comes. |
| gate | Needs the owner first: money, an account, a secret, a deployment or a product choice. |
| parked | Tried three times without passing. Notes say why. |

- The "done when" lines are the minimum acceptance checks. The Specify step
  may add checks to an item, but it may not remove one.
- Every item must also pass lint, typecheck, unit tests, build, rendered tests
  and the Coach fixture evaluation. Those are not repeated below.
- Items marked **second reviewer** touch the AI gateway, persistence or
  security, and get an independent review of the diff.

## Phase 0. Foundations

Branch `loop/phase-0-foundations`. This phase gives the loop the tools to check
its own work.

### F1. A fresh clone runs its scripts

- **Status:** done, `fe1f50d`
- **Done when:** in a new clone, `pnpm install --frozen-lockfile`, `pnpm test`,
  `pnpm lint` and `pnpm build` all exit 0 with no manual step.

### F2. A typecheck script that reports only real errors

- **Status:** done, `5a503d5`
- **Done when:** `pnpm typecheck` exists, and no error comes from `.ts` import
  paths, the compiler target or missing Cloudflare types.

### F3. The type check passes

- **Status:** done, `5efac89`
- **Done when:** `pnpm typecheck` exits 0 with no `any`, no `@ts-ignore`, no
  loosened compiler setting and no change in behaviour.

### F4. CI workflow

- **Status:** done, `8ab6281`. The first run on GitHub is still to be confirmed.
- **Done when:** `.github/workflows/ci.yml` runs every free check on pushes to
  `main` and `loop/**` and on pull requests, with read-only permissions and no
  secrets. Every command in it exits 0 in a new clone. The run on GitHub is
  green.

### F5. `CLAUDE.md` and this backlog

- **Status:** done, in the commit that adds this file
- **Done when:** every command named in `CLAUDE.md` exists in `package.json`,
  every path named in both files exists, and each plan phase has ordered items
  with acceptance checks.

## Phase 1. Claude gateway

Branch `loop/phase-1-claude-gateway`. Every item in this phase that changes
production code gets a **second reviewer**. The model is `claude-opus-5-5` on every route. Check the current
Claude API documentation before each item, because the request shape has
changed across model generations.

### G1. Pin down today's provider behaviour with tests

- **Status:** done
- **Goal:** a safety net before the rewrite.
- **Done when:** tests drive `lib/server/structured-provider.ts` through a fake
  `fetch` and cover provider selection, a successful structured reply, a
  malformed reply, a timeout and each error class with its HTTP status. No
  production code changes.
- **Result:** 14 provider tests in `tests/structured-provider.test.ts` and 9
  route tests in `tests/rendered-ai-routes.test.mts`, which call the built
  worker with a stubbed provider. Seven deliberate breaks of the production
  code were each caught by a test. Tests named "known gap" pin behaviour that
  G2, G3 and G5 change on purpose.

### G2. Claude adapter on the official SDK

- **Status:** done
- **Goal:** replace the raw `fetch` call to Claude with `@anthropic-ai/sdk`.
- **Done when:** one module owns the Claude call. It sends `claude-opus-5-5`,
  an explicit effort and an output limit large enough for thinking plus the
  answer. It never sends a disabled-thinking setting. Tests with a fake client
  cover success, API error, rate limit and timeout, and the three existing
  error classes still map to the same 502 and 503 responses.
- **Result:** `lib/server/claude-adapter.ts` owns the call on
  `@anthropic-ai/sdk` 1.22.0. It never sends less than 2,000 output tokens,
  sends the "disabled" effort level as `low`, makes one request per call and
  passes its key, base URL and log level explicitly. The second reviewer found
  two real defects, both fixed with a failing test first: a reply with broken
  JSON was reported as a provider outage, and `ANTHROPIC_BASE_URL` or
  `ANTHROPIC_LOG` in the environment could redirect or log the request.

### G3. Model, effort and output limit per route

- **Status:** done
- **Done when:** the Coach and task-draft routes use effort `low`, and the
  schedule route uses effort `medium`. Output limits are about 4,000, 2,000 and
  16,000 tokens. Each value is set in one place and covered by a test. The
  model allowlist that silently dropped the effort setting is gone.
- **Result:** `lib/server/ai-route-settings.ts` holds the table. Callers name
  their route, and the old output-limit option is now `openRouterMaxTokens`
  because it applies to that path only. `ANTHROPIC_EFFORT` steers the schedule
  route alone, in any letter case, and an unknown level falls back to the
  route's own. The OpenRouter path is unchanged. The second reviewer found no
  broken requirement and four gaps, all closed here.
- **Decided:** the limits do not grow with effort. The table is sized for the
  efforts the routes use, and the adapter's 2,000-token floor stays as a
  safety net.

### G4. Explicit provider selection

- **Status:** done
- **Done when:** an `AI_PROVIDER` setting names the primary provider and
  defaults to Claude. No code path picks a provider because its key happens to
  be present. Tests cover both keys set, one key set and no key set. With no
  key, the local scheduler still answers.
- **Result:** `lib/server/ai-provider.ts` is the one place a provider is
  chosen. `AI_PROVIDER` takes `claude` or `openrouter` in any letter case and
  defaults to `claude`. Any other value turns the AI off instead of guessing.
  A key for the provider that is not selected is never used. This changes
  behaviour: a setup with only `OPENROUTER_API_KEY` now needs
  `AI_PROVIDER=openrouter`, or the AI routes answer 503 and the local
  scheduler plans alone. `.env.example` names the setting. The second
  reviewer found nothing that had to be fixed. Two gaps it found are closed
  here: a stale comment, and rendered tests of the Coach route with no usable
  key. One more is a finding below.

### G5. Refusals and truncated answers

- **Status:** done
- **Done when:** a `refusal` stop reason and a `max_tokens` stop reason raise
  different errors with different messages. A refusal falls back to the local
  scheduler or a plain Coach reply. A truncated answer is retried once with a
  higher limit. Server-side refusal fallback is on. Tests cover each case.
- **Result:** `ClaudeRefusalError` and `ClaudeTruncatedError` are new, and
  both are still output errors. A refusal is never retried and leaves the
  schedule repair loop at once. The schedule and task draft routes answer 502
  with `claude_refused` or `claude_truncated`, so the student keeps the local
  plan or the manual form. The Coach answers a refusal with a plain reply. A
  truncated answer gets one more request with twice the output limit, and
  only when the time left is at least the time the first attempt took. Both
  attempts share one time budget. Every Claude request now goes through the
  SDK's beta Messages call with `fallbacks: "default"`, so a declined request
  is re-run on the model Anthropic recommends before LoadLens sees a refusal.
  The refusal category goes to the server log only. The second reviewer found
  nothing that had to be fixed.

### G6. Usage logging

- **Status:** done
- **Done when:** every model call logs one JSON line with route, provider,
  model, effort, latency, input tokens, output tokens, cached tokens, attempt
  number and stop reason. The line holds no prompt text, student text or key.
  A test checks the shape.
- **Result:** `lib/server/ai-usage-log.ts` writes one `ai_call` line to the
  server log for every request to a provider, answered or failed, on both
  providers. The line has 15 fields. Beyond the ten asked for, it carries the
  model that answered, the retry number after a truncated answer, the HTTP
  status and error class of a failed request, and the event name. Values from
  a provider reply are only accepted as whole numbers or plain identifiers. A
  failure to write the line cannot fail the call. The second reviewer found
  nothing that had to be fixed and three untested error paths, which now have
  tests.

### G7. OpenRouter as the fallback

- **Status:** done
- **Done when:** the routes call one interface with a Claude adapter and an
  OpenRouter adapter behind it. The OpenRouter adapter reports a truncated
  answer and a filtered answer with the same errors as G5. OpenRouter is used
  only after a Claude rate limit, overload or timeout. A validation failure
  goes to the repair loop, not to the other provider. Tests cover each branch.
- **Result:** `lib/server/structured-provider.ts` is the one interface, with
  `claude-adapter.ts` and the new `openrouter-adapter.ts` behind it. A second
  provider is off unless `AI_FALLBACK_PROVIDER` names it, because turning it
  on sends student text to a second company. It answers only after a 429, a
  529 or a timeout from the primary, inside the same time budget, and with its
  own settings for the route. Every other outcome of the primary is final.
  When the fallback cannot be reached either, the primary's failure is the one
  reported. The setting works in both directions. The call options gained
  `primaryTimeoutMs`, a shorter limit for the primary alone. No route sets it
  yet, so with today's limits a timeout uses the whole budget and no fallback
  follows it. H2 sets it. The second reviewer found nothing that had to be
  fixed.

### G8. Remove the legacy explanation route

- **Status:** done
- **Done when:** `app/api/claude/explanation/route.ts` and
  `lib/server/anthropic.ts` are deleted, nothing imports them, and tests that
  only covered them are removed or moved.
- **Result:** the route is gone and its path answers 404. Everything only it
  used went with it: its prompt file, its schema, types and parsers in
  `claude-contracts.ts`, its route setting and five tests. One change from the
  plan: `lib/server/anthropic.ts` was renamed to `lib/server/ai-gateway.ts`
  instead of deleted, because it carries the `server-only` guard that keeps
  the gateway and its keys out of the browser bundle. The schedule route still
  returns its own explanation with every plan, which is what the app shows.

### G9. Configuration and docs

- **Status:** done
- **Done when:** `.env.example`, `README.md`, `QUICKSTART.md` and
  `docs/architecture.md` describe Claude as the primary provider and OpenRouter
  as the fallback. They say that a setup holding only an OpenRouter key must
  set `AI_PROVIDER=openrouter`. The `ANTHROPIC_*` defaults are
  `claude-opus-5-5`. The README
  command list includes `pnpm typecheck`. The provider line in `CLAUDE.md` is
  updated.
- **Result:** the four documents and `.env.example` describe Claude as the
  provider, OpenRouter as the other provider or an opt-in fallback, and the
  `AI_PROVIDER=openrouter` rule for OpenRouter-only setups. A new test,
  `tests/env-example.test.ts`, reads the server code and fails when
  `.env.example` misses a setting the server reads, names one it ignores, or
  shows a Claude model other than `claude-opus-5-5`. The fixture evaluation no
  longer pins an older Coach model, so it runs on the shipped defaults.

### G10. Live check on the Claude API

- **Status:** done. It passed on December 26, on this phase's code.
- **Goal:** confirm the gateway against the real API before the phase closes.
- **Done when:** the owner has approved a budget and a way to supply a key. The
  30-case Coach evaluation and one schedule request run live on
  `claude-opus-5-5`. Pass rate, latency and token cost from the usage log are
  recorded. The run also confirms that the live API accepts the request as
  G5 sends it: structured output together with `fallbacks: "default"`. The estimate is 1 to 2 US dollars for one Coach run.
- **Result:** the task draft, the schedule and 30 of 30 Coach cases passed in one run, so the API
  accepts structured output together with `fallbacks: "default"`. A second run on phase 7's code
  passed too, with a syllabus and a plan with wishes: an AI plan takes about 20 seconds instead
  of 38, and a Coach message costs 2.5 cents instead of 4. Both runs cost 2.46 US dollars.
  `docs/evals/live-check-2026-12-26.md` has the times, the tokens and the costs. The script is
  `scripts/live-check.ts`, and a test runs it without the API.

## Phase 2. Guardrails

Branch `loop/phase-2-guardrails`. The Claude key should not reach a public
deployment before this phase is done.

### H1. The local scheduler is the default

- **Status:** done
- **Done when:** a first page load with no saved state makes no model call. The
  AI plan starts only from an explicit control. The screen shows which engine
  produced the current plan. An unchanged week never calls the model twice.
- **Result:** every load and every edit plans locally. The **Planning method**
  switch is replaced by one **Plan with AI** button, which reads **Try another
  AI plan** while an AI plan is on screen. Both plan headings name the engine.
  The request cache moved from the component into
  `lib/loadlens/ai-plan-request.ts`, where tests cover it. A check in a real
  browser against the built app saw no AI request on first load, on reload or
  after an edit, and one request per press. That browser check is not in the
  repository yet. T9 adds browser flows.

### H2. One time budget per request

- **Status:** done
- **Done when:** each AI request has one total time budget, and each attempt's
  timeout comes from what is left. The browser timeout is never shorter than
  the server's worst case. A test shows the worst-case duration. Each route
  sets `primaryTimeoutMs`, so a primary that times out leaves room for the
  fallback from G7.
- **Result:** `lib/loadlens/ai-time-budgets.ts` holds one budget per route:
  30 seconds for the Coach and the task draft, 120 seconds for a schedule.
  The browser waits 5 seconds longer than each. The schedule route's attempt
  loop moved to `lib/server/schedule-attempts.ts`, where each attempt gets
  what is left and a repair attempt needs at least 10 seconds. Before, three
  attempts of 120 seconds each could run for 6 minutes behind a browser that
  gave up after 90 seconds. One change from the wording above: the gateway
  sets the primary's limit itself, at two thirds of the budget whenever a
  fallback is configured, so no route can forget it. The budgets are first
  values. Revisit them with the live latency from G10.

### H3. Cancelled requests stop

- **Status:** done
- **Done when:** `request.signal` reaches the SDK call, and a test shows that
  aborting the request aborts the model call.
- **Result:** each route passes `request.signal` to the gateway, which hands
  it to both adapters. A cancelled request stops its model call, starts no
  truncation retry, no repair attempt and no fallback call, and is answered
  with status 499 and the code `request_cancelled`. A time limit is still
  reported as a timeout. Rendered tests abort a request to each of the three
  routes and see the provider call stop.

### H4. A deliberate retry count

- **Status:** done
- **Done when:** the SDK retry count is set on purpose, and a test shows the
  largest number of model calls one request can make.
- **Result:** the SDK's own retries stay at 0, now as a named setting with
  its reason: the SDK's time limit applies to each try, so its retries would
  break the one time budget from H2. Tests show a failed request is sent once
  for eight kinds of failure. The ceilings are named and tested: one call
  sends at most 2 requests to Claude and 3 with a fallback, so the Coach and
  the task draft make at most 3 provider requests and a schedule request at
  most 9, or 6 without a fallback.

### H5. Owner cookie fix

- **Status:** done
- **Done when:** a request whose cookie fails the owner pattern receives a new
  cookie along with its new owner id. A test covers a valid cookie, a missing
  cookie and a malformed cookie in `app/api/planner-state/route.ts`.
- **Result:** a malformed cookie now gets a new cookie with its new owner id,
  on every method. Before, the data was saved under an id the browser never
  received, so it was lost on the next visit. The tests call the built route
  with an in-memory SQLite database standing in for D1
  (`tests/helpers/fake-d1.ts`), which later storage items can reuse. The
  second reviewer, together with H15, H7 and H8, found no bug in it. It noted
  that the cookie has no `__Host-` prefix, so another site could plant one;
  H18 adds the prefix.

### H15. Cancellation survives the framework's copy of the request

- **Status:** done. Found in H6.
- **Done when:** the routes take the cancel signal from the request the worker
  received, not from the copy vinext hands them. A rendered test forces a
  garbage collection between the start of the model call and the abort, and
  sees the model call stop on each of the three AI routes. Unit tests cover
  the helper inside and outside the worker's context, with overlapping
  requests, and after a garbage collection.
- **Why:** in Node 22 (undici 6.29.1), a copy made with `Request.clone()`
  stops following the original's abort signal after a garbage collection.
  vinext copies each request that way before a route sees it, so a cancelled
  request stopped its model call only when no collection happened in between.
  The H3 rendered test passed on earlier runs and failed twice in a row while
  H6 was being verified. On Cloudflare the runtime is not Node, but the same
  path runs in the tests and in `pnpm dev`.
- **Result:** the worker keeps the request it received in an
  `AsyncLocalStorage` (`lib/server/request-signal.ts`), and the three AI
  routes read the cancel signal from it. It keeps the request itself, not
  only its signal, because Node also lets that signal stop following the
  caller once the request is collected. The rendered cancel test forces two
  garbage collections before it aborts. It failed on every run before the
  fix and passed on five runs after it. Two deliberate breaks were caught:
  keeping only the signal, and one route reading its own copy. The second
  reviewer found no bug, checked that overlapping requests keep their own
  context in the built worker, and confirmed on Node 22.23.5 that the
  rendered test exercises the fix. It also noted, as H12 does, that
  production needs Cloudflare's request signal setting for any of this to
  fire.

### H6. Scheduler runs once per request

- **Status:** done
- **Done when:** the schedule route computes the baseline plan once and passes
  it down. A test counts the runs. This also lowers CPU time on Cloudflare.
- **Result:** `prepareClaudeSchedule` in `lib/loadlens/claude-schedule.ts` runs
  the scheduler once and hands its baseline plan to the planning context and
  to every validation. A schedule request ran the scheduler up to 5 times
  before, twice up front and once more for each attempt, and runs it once
  now.
  `validateClaudeSchedule` on its own went from 2 runs to 1.
  `schedulerRunCount()` in `lib/loadlens/scheduler.ts` lets tests count runs.

### H16. Tests can never reach a real AI provider

- **Status:** done. Found in H15.
- **Done when:** tests stub the provider through one `fetch` that the test
  harness installs before any server code loads, and a call with no stub
  active fails the test without leaving the machine. The rendered cancel
  test passes when run alone with `--test-name-pattern`, and a test shows a
  call with no stub active is refused.
- **Why:** vinext wraps the global `fetch` the first time it handles a
  request, around the `fetch` that existed when the worker loaded. A
  rendered test that loads the worker before it installs its stub therefore
  talks to the real network. Run alone, the cancel test sent the demo week
  with a made-up key to the Claude API, which answered 401. The G10 dry run
  hit the same trap. No real key was involved either time.
- **Result:** `tests/helpers/network-guard.ts` becomes the only `fetch` in a
  test process. The test scripts preload it with `--import`, `stubFetch`
  installs its responder there instead of replacing `fetch`, and a call with
  no stub active is refused. The two tests that replaced `fetch` themselves
  now use `stubFetch`. Each of the 26 rendered AI tests passes when run
  alone. Two deliberate breaks were caught: no preload, and a stub that
  replaces `fetch` the old way. Rendered tests now reach the stub through
  vinext's `fetch` wrapper, as production calls do.

### H7. Daily AI quota per owner

- **Status:** done
- **Done when:** AI calls are counted per owner in D1 and refused past a daily
  cap with a clear message. The local scheduler still works at the cap. Tests
  cover the count, the cap and the next-day reset.
- **Result:** `lib/server/ai-allowance.ts` counts each AI request per owner
  and UTC day in the `ai_usage` table, in one statement that stops at the
  limit. The three AI routes count a request just before the first model
  call, so bad input and a missing provider key cost nothing, and past the
  limit they answer 429 `daily_ai_limit` with `resetAt` and `Retry-After`.
  The limit is `AI_DAILY_REQUESTS_PER_OWNER`, 30 by default (a choice for the
  owner to confirm). The check fails closed: without D1, or on a storage
  error, the routes answer 503 `ai_limit_unavailable` and call no model. The
  AI routes give a new browser its owner cookie, like the planner-state
  route, whose cookie code moved to `lib/server/owner.ts`. The plan view shows
  the server's message at the limit instead of "try again"; the Coach and the
  task form already showed it. The table is in `db/schema.ts` with a
  generated migration, and is also created on first use until H11. The
  second reviewer found no bug: it ran the counting statement in SQLite and
  checked that each route counts after its input checks and that every AI
  response carries the owner cookie. Its point that spending still has no
  ceiling went to H17, and its storage points to H11 and the findings.

### H8. Rate limit per address

- **Status:** done
- **Done when:** the AI routes refuse a burst from one address with a 429. The
  method works on Cloudflare Workers Free. Tests cover the limit and recovery.
- **Result:** `lib/server/ai-rate-limit.ts` counts AI requests per client
  address and UTC minute in the `ai_rate` table, one row per address, in one
  statement that stops at the limit and starts again in a later minute. The
  address comes from `CF-Connecting-IP`; an IPv6 client counts by its /64
  network, and requests without a usable address share one count. Past the
  limit the routes answer 429 `rate_limited` with `Retry-After` and call no
  model. The limit is `AI_REQUESTS_PER_MINUTE_PER_ADDRESS`, 10 by default (a
  choice for the owner to confirm: people behind one campus or office address
  share it). The three routes now call `admitAiRequest`
  (`lib/server/ai-admission.ts`), which checks the rate before the daily
  allowance, so a refused burst does not use up a browser's allowance, and
  counts nothing when no provider is configured. Both limits share their
  storage code in `lib/server/ai-limits.ts` and fail closed. The plan view
  shows the server's message for this refusal, as it does at the daily limit.
  Cloudflare's Rate Limiting binding was not used: its docs do not say whether
  it works on Workers Free, and two public reports from October and November
  2026 say it never refuses there. The table is in `db/schema.ts` with a
  generated migration, and is also created on first use until H11. Six
  deliberate breaks were caught: no limit within the minute, any other minute
  resetting the count, IPv6 counted per full address, a storage error letting
  the request through, the allowance checked before the rate, and the Coach
  route skipping the check. The second reviewer found no bug. Two fixes came
  from its points: a request with no usable client address is now logged,
  since all such requests share one count (H14 checks the header on the
  deployment), and `admitAiRequest` says that a request the allowance
  refuses still uses its address's place for that minute.

### H17. A daily AI budget for the whole app

- **Status:** done. **Second reviewer**, with H18. Found in H7.
- **Done when:** the AI routes refuse once the whole app has made a set number
  of AI requests in a UTC day, with its own message, and the local planner
  keeps working. The number is a server setting whose default the owner
  confirms. Tests cover the count across owners and the next-day reset.
- **Why:** the allowance per browser (H7) only binds browsers that keep their
  cookie. A script can drop the cookie or invent a new id for every request,
  and the limit per address (H8) can be spread over many addresses. Only a
  total per day caps what the Claude key can spend. The second review of H8
  put numbers on it: one IPv4 address can still get 14,400 AI requests a day
  past the limit per minute, a host with an IPv6 /48 holds 65,536 /64
  networks, and one schedule request can make several provider calls.
  Consider a coarser /48 tier as well.
- **Result:** `spendAppDailyAiRequest` in `lib/server/ai-allowance.ts` counts
  the whole app's AI requests per UTC day in the `ai_budget` table, with the
  same one-statement count as the allowance. `admitAiRequest` checks it last,
  after the rate limit and the browser's allowance, so requests those refuse
  cannot use it up for everyone. Past the limit every AI route answers 503
  `app_daily_ai_limit`, with `resetAt` and `Retry-After`, and calls no
  model; 503 rather than 429 because the app, not the caller, is out of
  requests. The plan view shows the server's message. The limit is
  `AI_DAILY_REQUESTS_TOTAL`, 50 by default, put to the owner on a decision
  card (50, 150 or 500) with estimates of about 6 cents per Coach message
  and 20 to 25 cents per schedule attempt from the measured request sizes,
  before any live numbers. The coarser /48 tier was left out: with the total in
  place it only changes who runs out first. The table is in `db/schema.ts`
  with a generated migration, and is also created on first use until H11.
- **Second review:** no request gets past the limits, is counted twice, or
  reaches the model uncounted. Its point that one address or one browser can
  use up the whole day's budget went to the owner, who chose a daily cap per
  address (H19).

### H18. An owner cookie other sites cannot plant

- **Status:** done. **Second reviewer**, with H17. Found in the second review
  of H5, H7 and H8.
- **Done when:** on https the owner cookie is named `__Host-loadlens_owner`,
  which browsers refuse to accept from another host or with a narrower path,
  and a request carrying two owner cookies is treated like a malformed one.
  Tests cover both names and the duplicate case. Done before H14.
- **Why:** the cookie has no prefix. If the public demo's parent domain is not
  a public suffix, another site under it can set `loadlens_owner` with
  `Domain=` and `Path=/api`. Browsers send that cookie first, the code takes
  the first match, and from then on the student's planner saves go under an
  id the other site knows. Renaming the cookie starts every browser with a
  new id, so saved planner state on an existing deployment is not carried
  over. That does not matter for the move to a new database in H14.
- **Result:** on https `lib/server/owner.ts` reads and sets only
  `__Host-loadlens_owner`, with `Secure`, `Path=/` and no `Domain`, and
  ignores a plain `loadlens_owner` cookie, so a planted one opens nothing.
  Plain http, as in local development, keeps the plain name, because the
  prefix needs `Secure`. A request with two owner cookies of one name gets a
  new id, as a malformed one does. Saved state is not carried over from the
  old name on purpose: adopting a plain cookie would let a planted one in for
  a browser's first visit. Five unit tests cover the names and the duplicate
  case, and a test against the built planner-state route shows the planted
  cookie reading nothing. Two deliberate breaks were caught: accepting the
  plain name on https, and trusting the first of two cookies.
- **Second review:** found that a valid cookie was never sent again, so it
  expired a year after the first visit and took the saved data with it, a
  bug older than H18. Since the review fixes, the planner-state route renews
  it on each visit. Its point about plain http on a custom domain is in the
  findings.

### H9. Origin check and smaller bodies

- **Status:** done. **Second reviewer**, with H17 and H18.
- **Done when:** AI routes reject a request whose `Origin` is not the site. The
  Coach and planner-state body limits are cut to sizes justified by measured
  real requests. Tests cover each rejection.
- **Result:** `lib/server/request-guards.ts` holds both checks. The three AI
  routes call `crossSiteRefusal` first, which answers 403
  `cross_site_request`, with no cookie, count or model call, when `Origin` is
  present and differs from the request's own origin. A request without
  `Origin` passes, since only browser pages send it and anything else could
  forge it. `readBodyText` stops reading at a route's limit, whatever
  `Content-Length` says, and the route answers 413. The limits come from
  measured bodies, using the demo week and the same week copied three and
  four times over: the Coach goes from 200,000 characters to 100 KB (79 KB
  measured for the triple week with the longest chat it accepts), and
  planner state from 250 KB to 150 KB (121 KB for the quadruple week). The
  task draft (8 KB) and schedule (100 KB) routes had no limit at all and read
  any body whole; they get one too, which goes past the done-when but is the
  same fix in the same file. Three deliberate breaks were caught: comparing
  host names only, checking only the declared length, and the Coach route
  skipping the origin check.
- **Second review:** found that a planner save whose body is `null`, or an
  upload that breaks off, was answered 500 and logged as a storage failure.
  Since the review fixes, both get a 400 and no storage log line. Its point
  about a proxy in front of the dev server is in the findings.

### H10. No internal detail in error responses

- **Status:** done. **Second reviewer**, with H17, H18 and H9.
- **Done when:** responses carry a generic message, and the detail, including
  the validator's reason, is logged on the server. Tests check both.
- **Result:** two responses carried detail. The schedule route's 502 sent the
  validator's reason, which can name the student's tasks; it now stays in
  the log as `reason`. The planner-state route's 500 sent the storage error's
  own text, such as a D1 message naming the table; it now answers a plain
  message and logs the operation, error type and reason. Two failures were
  answered plainly but left nothing useful in the log: the task draft's
  invalid output now logs its error type and reason, and the Coach's now
  logs the reason next to the type it already logged. The tests capture the
  server log and check the detail is there and not in the response. Three
  deliberate breaks were caught, one for each kind of leak or gap.
- **Second review:** no internal detail is left in a response, and no log
  line carries a key, a cookie, an owner id or an address. Its point that
  the schedule warning can name a student's tasks is in the findings.

### H11. Rely on the migration

- **Status:** done, after H12. **Second reviewer**, with H17, H18, H9, H10
  and H12. The dev server's local database needs the migrations too, and the
  command that applies them reads the Wrangler config from H12.
- **Done when:** `db/planner-state.ts` no longer creates the table on each
  request, and a missing table gives a clear server log line. Since H7, H8
  and H17 the same goes for `ai_usage`, `ai_rate` and `ai_budget`, which
  `countRequest` in `lib/server/ai-limits.ts` creates on each AI request, at
  three extra D1 round trips per AI request. The second review noted that the generated
  migrations use plain `CREATE TABLE`, so they fail on a database where the
  app already created the tables. The new database in H14 gets the
  migrations before its first request.
- **Result:** `db/planner-state.ts` and `countRequest` no longer create
  tables, which saves a D1 round trip on every planner request and three on
  every AI request. A missing table now fails the request as any storage
  error does, and `db/storage-error.ts` adds to the server log line the table
  and the command that applies the migrations:
  `wrangler d1 migrations apply DB --remote`, or the new
  `pnpm db:migrate:local` for the dev server. The
  test D1 applies the migrations in file-name order, as Wrangler does, and
  `createFakeD1({ migrated: false })` stands for a database without them.
  The limits' storage log line now carries the error text too, as the
  planner route's has since H10; D1 error texts name tables and columns,
  never the bound values.
  Seven tests failed first: no `CREATE TABLE` from the planner, the
  allowance, the budget or the rate limit, and the log line for each missing
  table, in the unit tests and through the built worker. On the dev server
  in the local Workers runtime, a fresh database migrated with
  `pnpm db:migrate:local` saved and read planner state, and an unmigrated
  one answered the plain 500 and logged that the database has no
  `planner_states` table, with the command. A local database the old code
  set up stops the
  first migration with `table planner_states already exists`; QUICKSTART
  gives the one command that records that migration as applied, which was
  tried on such a database.
- **Second review:** found that the QUICKSTART note covered only the first
  migration, while a database that also counted AI requests has more old
  tables. It now lists which migration creates which table, and the steps
  were tried on a local database with two old tables.

### H12. Wrangler configuration for the owner's Cloudflare account

- **Status:** done. Moved ahead of H11, whose local migration step needs it.
- **Done when:** a Wrangler config with the `DB` binding exists and builds
  locally. It contains no account id, token or secret. Nothing is deployed.
  The config is checked against the Cloudflare docs for whatever setting makes
  `request.signal` abort when the browser disconnects, which H3 relies on.
  Found in H15 (Cloudflare changelog, November 2026): a compatibility date of
  `2026-11-17` or later turns it on, and older dates need the
  `enable_request_signal` flag. The generated config uses `2026-05-15`.
  `nodejs_compat`, which `AsyncLocalStorage` needs, is already set.
- **Result:** `wrangler.jsonc` is the Wrangler config, and `vite.config.ts`
  builds from it instead of from settings derived from `.openai/hosting.json`
  (the Sites packaging still copies that file). It names the Worker
  `loadlens`, binds D1 as `DB` with a placeholder database id and
  `migrations_dir` set to `drizzle`, keeps Workers logs on, and holds no
  account id, token or secret. The installed Workers runtime supports
  compatibility dates up to 2026-05-15, so the date stays and the
  `enable_request_signal` flag turns on the disconnect signal, as the
  Cloudflare changelog of 2026-11-02 describes. That change leaves
  `request_signal_passthrough` off; the routes pass the signal to the
  provider call themselves. `tests/wrangler-config.test.ts` checks the source
  and `tests/rendered-wrangler-config.test.mts` the copy the build writes for
  deployment. The dev server ran in the local Workers runtime with the new
  config and served the home page and the saved-state route. Wrangler's D1
  commands read `wrangler.jsonc` itself; only deploy, preview and versions
  follow the build's copy, whose `migrations_dir` would point inside `dist/`.
  The build used to name the database `site-creator-d1` for ChatGPT Sites;
  a Sites deployment of this code is untested.
- **Second review:** no config mistake. Its points about leftovers from the
  Sites hosting are in the findings.

### H13. Secret scan in CI

- **Status:** done
- **Done when:** CI fails on a committed secret, shown with a throwaway fake
  key on a test branch, and passes on the current history.
- **Result:** CI has a `secrets` job. It downloads gitleaks 8.30.1, checks
  the file against the published checksum, and scans every commit with the
  default rules plus an OpenRouter rule in `.gitleaks.toml`, redacting what
  it finds. The default rules know Anthropic keys but catch an OpenRouter key
  only on a line that names a key. In a throwaway clone, a test branch whose
  newest commit held a fake Anthropic key and a fake OpenRouter key failed
  the scan with both found, and the default rules alone found only the
  Anthropic one. The current history, 33 commits across every loop branch,
  passes. The job runs on GitHub once pushes work; it needs no secrets.

### H19. A daily AI cap per address

- **Status:** done. **Second reviewer.** Found in the second review of H17.
  The owner chose a daily cap per address over Cloudflare Turnstile and over
  leaving it until after launch, on a decision card on 2026-12-18.
- **Done when:** each client address, counted as the rate limit counts it
  (IPv4 address, or IPv6 /64 network), may make a set number of AI requests
  per UTC day, 20 by default (`AI_DAILY_REQUESTS_PER_ADDRESS`), under the
  whole app's 50. Past it every AI route answers 429 with its own code and a
  message that says when AI comes back, and calls no model; another address
  still gets through. `admitAiRequest` checks it after the browser's
  allowance and before the app's budget, so a request the browser's
  allowance refuses does not use its address's day, and a request the cap
  refuses does not use the app's budget. The table keeps no day-by-day
  history of addresses. The plan view shows the server's message. Tests cover
  the cap, the next-day reset, the order, a database without the migration
  and the setting.
- **Why:** one address at 10 a minute spends the whole day's 50 requests in 5
  minutes, and AI then stops for everyone until midnight UTC.
- **Result:** `spendAddressDailyAiRequest` in `lib/server/ai-allowance.ts`
  counts AI requests per client address and UTC day in the new
  `ai_address_day` table (migration `0004_naive_hitman.sql`), one row per
  address reused each day, with the rate limit's one-statement count: a later
  day starts again, and an earlier day (clocks that disagree) counts toward
  the stored one. The address is the rate limit's (`clientAddressKey`).
  `admitAiRequest` checks the cap third, after the browser's allowance and
  before the app's budget. Past it every AI route answers 429
  `address_daily_ai_limit` with `resetAt` and `Retry-After` and calls no
  model. The plan view shows the server's message; the Coach and the task
  draft already show any refusal's message. The cap is
  `AI_DAILY_REQUESTS_PER_ADDRESS`, 20 by default. With the defaults, a
  browser that stays on one network meets the cap before its own 30, so the
  allowance now binds browsers that move between networks. The new unit
  tests and three rendered tests failed first. Five deliberate breaks were
  caught: no cap within the day, no reset on a new day, IPv6 counted per full
  address, the cap checked before the allowance, and the budget checked
  before the cap.
- **Second review:** no bugs. It ran the upsert in SQLite and found that the
  rendered tests allow only the intended order. Its three risks went to the
  docs: IPv6 still counts by /64, so a holder of a /48 can spend the day's 50
  (kept open in the findings); rows are never deleted, so the table keeps
  each address's latest day (added to the old-rows finding, and the comments
  now say so); and both address limits trust `CF-Connecting-IP`, which H14
  now checks gives each visitor their own address. Its nit, that the docs
  promised 30 requests a browser where one network now stops at 20, is fixed.

### H14. Accounts, keys and the first deployment

- **Status:** online since December 26, on the owner's account, from
  `loop/phase-7-first-deployment`. What still waits for the owner is below.
- **Result:** the database has every migration, `CANVAS_LINK_KEY` is set, and the daily job is
  on. In Chromium the live site opened, saved a week and showed it again after a reload, with
  the security headers on every answer. Cloudflare's own numbers for the CPU time, against the
  limit of 10 ms: 4.5 ms for half of the requests in normal use and 57 ms for the slowest in a
  hundred, 12 ms for half of them when 15 pages loaded at once, and about 16 ms for an AI plan
  up to the question to the model. The limit has slack: none of about 180 requests was stopped.
- **With the owner's keys:** the same afternoon the owner entered the Claude key and the settings of
  the Google client. All six AI requests from the live pages worked
  ([results](evals/live-check-2026-12-26.md#the-live-site)). Google takes the client and its return
  address, and refuses the same client with another address.
- **Signed in:** the owner then signed in with Google on the live site, so the client's secret is
  right too, and set a monthly spend limit for the organization in the Claude Console.
- **Read with the owner's next sign-in:** the minute with an AI plan took 29 ms of CPU time at
  most, since the wait for the model costs none. Two networks count under two addresses. Up to the
  second deployment, of December 27, the site had 272 requests, and none was stopped.
- **Done when:** the owner has a dedicated workspace in the Claude Console with
  a monthly spend limit and separate development and production keys, a
  spending cap on the OpenRouter key, a D1 database with the migration applied
  and the secrets set in their own Cloudflare account: the provider keys,
  `CANVAS_LINK_KEY`, which `openssl rand -base64 32` makes (P25), and
  `GOOGLE_CLIENT_ID` with `GOOGLE_CLIENT_SECRET`, from a client at Google that has
  the deployment's `/api/account/callback` as a redirect URI (P12). The app is
  deployed there, and the AI routes are measured against the 10 ms CPU limit of
  Workers Free before the public link changes. Requests reach the worker with
  `CF-Connecting-IP` set from the real visitor, since the rate limit and the
  daily cap per address count by it: requests from two networks must count
  under two addresses, or every visitor shares one count of 20 a day (the
  rate limit logs "AI rate limit found no client address" when the header is
  missing). The loop prepares the exact steps. The owner runs or approves
  each one.

## Phase 3. Schemas and prompts

Branch `loop/phase-3-schemas-prompts`. Every item gets a **second reviewer**.

Paused after S4 on December 19, when the owner moved on to phase 4. S1 to S4
are on the branch, S4's second review is batched with phase 4's, and S5 to S9
stay todo.

### S1. One fixed schedule schema

- **Status:** done. Its second review is batched with the next items.
- **Done when:** the schedule output format is the same for every request: a
  list of block id and start time pairs plus the narrative fields. Legal start
  times move into the prompt. `validateClaudeSchedule()` still rejects every
  illegal start, shown by tests.
- **Result:** `CLAUDE_SCHEDULE_SCHEMA` in `lib/loadlens/claude-schedule.ts` is
  one fixed schema: `placements` is a list of `{ blockId, startAt }`, plus the
  narrative fields. It names no block ID and no time, so the provider compiles
  it once and caches it for 24 hours, where each request used to send a new
  schema with an enum of legal starts for every block. The legal starts were
  already in the prompt's planning context (`candidateStartAts`); the prompt's
  rules and example now describe the list. `parseClaudeScheduleOutput` rejects
  a repeated, unknown or missing block ID, a placement with extra properties,
  a malformed time, and any start that is not one of that block's
  `candidateStartAts`, with an error naming the block that the repair attempt
  receives. Tests cover five kinds of illegal start: off the 15-minute grid,
  before the task may start, ending after the deadline, during a fixed event
  and after the horizon. A rendered test shows two different weeks get the
  same schema. Three deliberate breaks were caught: no candidate check, a
  repeated block accepted, and a schema that changes per request. The prompt
  version label is unchanged until S5 settles prompt versions, and the live
  run is S9. `docs/claude-plan-evaluation.md` describes the new format.

### S2. Coach changes as a list

- **Status:** done. Its second review is batched with S1 and the next items.
- **Done when:** Coach changes are a list of field and value pairs with an
  enumerated field name. The schema has far fewer than 16 union-typed
  parameters, checked by a test that counts them. All 30 fixture cases pass.
- **Result:** the live Coach output lists changes as `{ field, value }`
  pairs: `field` is an enum of the 16 change keys, and `value` is one union of
  string, integer, boolean or a list of integers. `COACH_MODEL_OUTPUT_SCHEMA`
  went from 16 union-typed parameters, the provider's whole limit per
  request, to one. A test counts them: at most two for the Coach and schedule
  schemas, and the task draft's eight stay under the limit (S3 revisits it).
  `parseCoachStructuredModelOutput` turns the list into the same changes
  object as before and rejects an unknown field, a field named twice, a
  missing value and extra keys; every field keeps its type and range checks.
  The prompt, now `loadlens-coach-v9`, says to list only the fields a
  proposal sets, and its examples show lists. The fixture cases use the
  branch format, so all 30 pass unchanged. Three of four deliberate breaks
  were caught: a field named twice, an unknown field, and unions back in the
  schema. The fourth, skipping the field checks in the new list parser, was
  not, because `parseCoachModelOutput` repeats those checks for every
  proposal; S3, which replaces the hand-written parser, removes the
  duplication. The OpenRouter fallback gets the same schema, and the live
  check of both providers is S9.

### S3. One definition per contract

- **Status:** done. One pass per contract: task draft, schedule, Coach. Its second review is batched with S1 and S2.
- **Pass 1, task draft (done):** `lib/loadlens/contract.ts` holds small
  builders (string, integer, boolean, oneOf, nullable, arrayOf, object). The
  task draft contract and the planning context of its request are each defined
  once with them; the output format is the same one the model received before,
  which a test pins. The hand-written shape checks are deleted, and the range
  checks for title length, dates and minutes stay. No new dependency: zod is
  only a transitive package here, and the builders cover what structured
  outputs allow. Checks: tests failed first; five deliberate breaks caught.
  Deliberate change: the planning context of a task draft request now refuses
  extra keys (the old route ignored them). The client sends exactly the three.
- **Pass 2, schedule (done):** the schedule contract is defined once with the
  same builders, and a test pins its output format to the one S1 made. Shape
  problems keep the wording the logs know ("unexpected schedule shape",
  "invalid placement") followed by the contract's path. The checks for text
  lengths, list sizes, legal starts and the quantifier rule stay. Checks:
  tests failed first; three deliberate breaks caught.
- **Pass 3, Coach (done):** the envelope and the change fields are each
  defined once; the output format is pinned to the one S2 made. The branch
  parser and the route's second way in are deleted: the evaluation fixtures,
  and the route tests write the branch form and send it through
  `tests/helpers/coach-envelope.ts`, which keeps unknown keys and wrong values
  (keys a branch leaves out get the envelope's empty values); seven rendered
  tests send a literal envelope. The field checks now run once, which
  closes the gap S2's deliberate break found. Field problems keep their old
  wording ("Coach weekdays are invalid"), and shape problems read "Coach
  response has an unexpected shape" with the path. Existing assertions are
  unchanged; the tests that called the branch parser now call the one parser
  through the helper. Checks: tests failed first; six deliberate breaks caught.
- **Second review (S1 to S3, batched):** no bugs. Fixed: the illegal-start
  message printed the model's own text, which `Date.parse` can accept around a
  real time and which the route logs; it now prints the normalised time. An
  unknown key is named only when it looks like an identifier. Two rejection
  tests and the malformed evaluation fixture now fail only for the reason they
  name. Recorded: the schemas match before and after S3 in content, but
  `description` now comes after `items` or `anyOf` in two places, so the first
  request after a deploy may compile the format once more.
- **Done when:** each contract is defined once and yields the TypeScript type,
  the request validation and the model output format. The hand-written parser
  it replaces is deleted. Range and length checks stay in local validation.
  Existing contract tests pass without weaker assertions.

### S4. Prompt caching

- **Status:** done. In G10's second live run nearly a third of what the Coach sent
  came from the cache, and so did the fixed part of the second AI plan.
- **Result (code):** the Claude adapter sends each route's fixed system prompt
  as one text block with an ephemeral cache marker, and the student's data
  stays in the user message after it. A test sends two requests with different
  data and checks that everything before the messages is byte-identical. The
  usage log already records cache reads (`cachedInputTokens`). Notes: the task
  draft prompt is under the 512-token minimum of Claude Opus 5.5, so it will
  not be cached; the Coach and schedule prompts are well over it. The
  OpenRouter adapter is unchanged: whether its route to Claude honours the
  marker needs its current documentation, so that is a follow-up. A rendered
  test that read the system prompt with `String()` now uses `JSON.stringify`,
  so it still checks the text. Checks: two tests failed first; all six pass;
  two deliberate breaks caught.
- **Second review (with T3):** no bugs. Fixed: the usage line now has
  `cacheWriteInputTokens`, and says what `inputTokens` counts for each
  provider, so the live run can show what caching saves; the prefix test now
  compares every field before the messages. Open: a rendered test per route
  that two requests with different data send the same system prompt, format
  and thinking settings.
- **Done when:** static system prompts are marked cacheable, and everything
  that changes per request sits after them. A test checks that two requests
  share an identical prefix. A live run shows cached tokens in the usage log.

### S5. Trim the schedule prompt

- **Status:** done, with P8 and P10. The system prompt is one constant text.
- **Done when:** the unused refinements in `lib/server/claude-schedule-prompt.ts`
  are deleted, and the route no longer accepts `promptIteration` from the
  request body.

### S6. Replace the narrative word ban

- **Status:** done another way, with P8 and P10. The model writes no text any more,
  so there is nothing to cite or to forbid. LoadLens writes it (ADR 0006).
- **Done when:** the schedule narrative cites validated fact ids, and numbers
  are rendered from validated data. The word list that rejected valid plans is
  gone. Tests show a narrative with ordinary counting words is accepted.

### S7. One slot rule

- **Status:** done, with P8 and P10. The schedule contract uses the scheduler's
  own `buildSlots` and `measurePlan`.
- **Done when:** the scheduler and the AI context share one helper for slots
  and preferred slots, and a test pins the single rule.

### S8. Validate input dates

- **Status:** done, on `loop/phase-6-polish`. P1f did the oversized horizon.
- **Done when:** scheduling input with a malformed date, an end before its
  start or an oversized horizon is rejected with a 400. Tests cover each.
- **Result:** the schedule route had a looser check of its own, so a week that
  ended before it began, or a date such as "soon", went on to the paid call. It
  now uses the checks of the Coach and of a saved copy
  (`parseSchedulingInput` in `lib/loadlens/planner-items.ts`), and the task
  draft uses the one for the week's start and end. Both refuse a day that its
  month does not have, which `Date.parse` reads as a day of the next month.

### S9. Re-run the evaluations

- **Status:** half done. G10's second run covers Claude, the primary model
  (`docs/evals/live-check-2026-12-26.md`). The fallback through OpenRouter is still a
  gate, because it spends money.
- **Done when:** the Coach and schedule evaluations run live on the new schemas
  and prompts for both the primary and the fallback model, and the results are
  recorded next to the earlier runs in `docs/evals/`.

## Phase 4. Structure and tests

Branch `loop/phase-4-structure-tests`. This phase can run alongside phase 3.

### T1. Delete unused files

- **Status:** done.
- **Result:** `app/chatgpt-auth.ts` and `examples/d1/` are deleted. Nothing
  imported or configured them: only this backlog named them, and lint,
  typecheck, the tests and the build pass without them. No new test, since the
  checks themselves prove nothing used the files.
- **Done when:** `app/chatgpt-auth.ts` and `examples/d1/` are gone and nothing
  referenced them.

### T2. Shared scheduling helpers

- **Status:** done.
- **Result:** `lib/loadlens/scheduling-helpers.ts` holds the slot size, the
  longest split block, rounding up to a slot, the overlap rule, the local day
  key and the hash. The scheduler and the AI planning context import them, and
  so does the Coach context, which had a third identical copy of the hash. A
  test pins the hash's output, because plan and Coach fingerprints depend on
  it, and a source check fails if a copy comes back. The shared slot-building
  rule itself is S7. Checks: tests failed first; all six pass; two deliberate
  breaks caught.
- **Done when:** slot size, local day key, hashing and overlap logic exist once
  and are imported by both `lib/loadlens/scheduler.ts` and
  `lib/loadlens/claude-schedule.ts`.

### T3. One way to reach the database

- **Status:** done; its second review is batched with S4's.
- **Choice:** prepared statements written in SQL everywhere, and the unused
  Drizzle client (`db/index.ts`, imported by nothing) is deleted. Reasons: the
  two modules that use D1 already work this way; the limit counts rely on
  single conditional upserts with `RETURNING`, which read most plainly as SQL;
  and the Worker carries less code under the 10 ms CPU limit. Drizzle stays as
  the tool that writes migrations from `db/schema.ts`, which is why
  `drizzle-orm` stays a dependency. A test fails if runtime code imports
  Drizzle again. Checks: the test failed first; all six pass.
- **Second review (with S4):** no bugs. Fixed: the test now also catches
  single quotes, bare and dynamic imports, and a value import of the schema.
  Left as is: `drizzle-orm` could move to devDependencies, with no effect at
  runtime.
- **Done when:** the routes either use Drizzle everywhere or the unused Drizzle
  runtime code is removed. The choice and its reason are recorded.

### T4. Scheduler property tests

- **Status:** done.
- **Result:** `tests/scheduler-properties.test.ts` builds 100 seeded weeks
  with random classes, availability, tasks, windows, splitting rules, reserves
  and rhythms, and checks every plan: no block overlaps another block or a
  fixed event, every block sits inside its task's window and the available
  time, each task's placed and unplaced minutes add up to its estimate, a task
  that may not be split gets at most one block, and the scheduled-minutes
  metric matches the blocks. A failure names its seed. It adds about two
  seconds. No dependency: the generator is ten lines. Checks: all six pass;
  three deliberate breaks of the scheduler were caught (ignoring fixed events,
  inventing minutes, stretching a deadline).
- **Done when:** generated inputs never produce overlapping blocks, a block
  outside its window, or lost or invented minutes.

### T5. Tests that exercise the UI

- **Status:** done, in three passes.
- **Done when:** the task editor, the Coach panel and the planning method
  switch each have a rendered test that fails when the behaviour breaks. The
  matching test that only searched source text is deleted.
- **Pass 1, task editor:** `tests/rendered-ui-task-editor.test.mts` opens the
  built app in Chromium through `tests/helpers/browser-app.ts`: a local server
  in front of the built worker with a fresh in-memory D1, where the page may
  reach nothing else. It shows that a task imported from Canvas offers no
  Delete, that a task the student entered can be deleted, and that the week
  is replanned without it. Three deliberate breaks each failed it: Delete
  offered for imported tasks, a Delete that skips the replan, and a Delete
  button that does nothing. The second one passed at first, because the grid
  hides the blocks of a deleted task even in a stale plan, so the test also
  checks the plan's own "Flexible work placed" total.
  `tests/weekly-task-editor-ui.test.ts`, which only searched source text, is
  deleted. Chromium comes from Playwright 1.63.0, a new dev dependency pinned
  to the browser build of the development container, and CI installs the
  browser before the rendered tests.
- **Pass 2, Coach panel:** `tests/rendered-ui-coach.test.mts` stubs the model
  and fills the transcript until it scrolls. It shows that a change proposal
  is scrolled into view, below the transcript's scroll padding; that Apply,
  Edit and Cancel sit outside the transcript and stay clickable after it is
  scrolled to the top; that the week changes only on Apply; that Cancel
  leaves the week as it was; and that Edit hands the request back in the
  composer with focus. Four deliberate breaks each failed it: no scroll to
  the proposal, the decisions moved into the transcript, an Apply that
  cancels, and an Edit that drops the request. `tests/coach-ui.test.ts`,
  which only searched source and CSS text, is deleted.
- **Pass 3, Plan with AI:** the planning method switch became the Plan with
  AI button in phase 1, so `tests/rendered-ui-plan-with-ai.test.mts` tests
  the button. With a stubbed model it shows that the week starts on the
  local scheduler with no AI request and no switch on screen, that one click
  sends exactly one plan request and names the AI as the engine, that an
  edit replans locally and that reloading the saved week asks for nothing,
  and that while another AI plan is prepared the current AI plan and its
  review score stay on screen. Four deliberate breaks each failed it: an AI
  request when saved data loads, a replan that keeps the AI label, an AI
  request on page load, and a new request that clears the review score.
  The page's own network-idle signal never settles, because a save leaves
  its response body unread, so the browser helper waits for its server to
  go quiet instead. `validSchedule` moved to `tests/helpers/schedule-reply.ts`
  for both rendered suites. `tests/plan-engine-ui.test.ts`, which only
  searched source text, is deleted.

### T6. Split `app/LoadLensApp.tsx`

- **Status:** done, in eight passes. The second review of the saving and
  state hooks (passes 5 to 7), batched with T7, found no bugs and two gaps
  in the tests, which the commit after T7 closes.
- **Done when:** state lives in a hook or reducer, persistence in its own hook,
  and the week grid, task editor, plan summary and rhythm settings are separate
  components. No file is over about 400 lines. Behaviour is unchanged.
- **How each pass is checked:** all six checks, including the browser tests
  from T5, and the server-rendered planner page compared with the T5 build:
  it must match byte for byte once asset hashes and the per-build deployment
  id are masked.
- **Pass 1, week views:** `WeekGrid`, `WorkloadHeatmap` and `ScheduleList`
  moved to `app/weekly-planner/`, with the layout constants and the time and
  duration formatting they share in `app/weekly-planner/calendar.ts`.
  `app/LoadLensApp.tsx` went from 2,307 to 1,826 lines. The page matched.
- **Pass 2, task editors:** the new-task form (`TaskComposer.tsx`), the
  calendar item editor (`CalendarItemEditor.tsx`) and the estimate card for
  imported tasks (`EstimateCard.tsx`) moved to `app/weekly-planner/`, with
  the date input conversions in `date-inputs.ts`. `app/LoadLensApp.tsx` is
  down to 1,146 lines. `tests/ai-time-budgets.test.ts`, which checks that
  every AI request from the browser takes its waiting time from the shared
  budgets, now reads every Weekly Planner file, because the task draft
  request moved with the form. The page matched.
- **Pass 3, plan summary and review:** the feasibility panel and the
  planning metrics became `PlanStatus` and `PlanMetrics`
  (`PlanSummary.tsx`), the plan review card moved to
  `ClaudeScheduleCard.tsx` with its `AiPlanState` type, and the sentences
  that describe a plan moved to `plan-text.ts`. `app/LoadLensApp.tsx` is
  down to 1,014 lines. The page matched.
- **Pass 4, work rhythm and review rail:** the toolbar's work rhythm control
  and the rail's preference card became `WorkRhythmSelect` and
  `WorkRhythmCard` (`WorkRhythm.tsx`). The save card, the estimates card
  and the tradeoffs card became `AcceptPlanCard`, `TaskEstimatesCard` and
  `TradeoffsCard` (`ReviewRail.tsx`), each working out what only it shows.
  `app/LoadLensApp.tsx` is down to 903 lines. The page matched.
- **Pass 5, saving:** loading, saving and resetting the saved week moved to
  `usePlannerPersistence` (`app/usePlannerPersistence.ts`), written so the
  Course Planner can use it in T7. The planner builds the saved snapshot
  with `useMemo` over the same values the save used to watch, so it saves
  exactly when it did before, and applies a loaded snapshot in
  `restoreSavedPlanner`. A new browser test,
  `tests/rendered-ui-saved-planner.test.mts`, checks that a change is
  saved, comes back after a reload, and is cleared by Reset weekly data.
  It passed on the code before the move, and it caught four deliberate
  breaks after it: no restore, no save, a reset that keeps the data, and a
  snapshot that misses the work rhythm change. `app/LoadLensApp.tsx` is
  down to 868 lines. The page matched.
- **Pass 6, the week's state:** the week's commitments, tasks, plan, AI plan
  request and saving moved to `useWeeklyPlanner`
  (`app/weekly-planner/useWeeklyPlanner.ts`), which uses
  `usePlannerPersistence`. Every change still replans with the local
  scheduler; the hook calls `onReplan` first, which the screen uses to drop
  the Coach's undo. The screen keeps what only it shows: the open dialogs,
  the calendar view and the Coach. Two browser checks were added: Save
  schedule keeps the plan after a reload and a replan offers a
  replacement, and a replan removes the Coach's undo. With them, the tests
  caught four deliberate breaks: no `onReplan`, a Save schedule that does
  nothing, a snapshot without the saved plan, and no replacement offer.
  `app/LoadLensApp.tsx` is down to 593 lines. The page matched.
- **Pass 7, the Coach:** opening and closing the Coach drawer, sending a
  message about the week, and applying or undoing a confirmed change moved
  to `useWeeklyCoach` (`app/weekly-planner/useWeeklyCoach.ts`). The
  sessions of both planners stay in the screen, which passes the weekly
  one in. A new browser test checks that Ask LoadLens about this closes
  the item's editor, opens the Coach on that item, and returns focus to
  the planner's Coach button on close. It caught three deliberate breaks:
  the editor left open, the wrong item selected, and no focus return.
  `app/LoadLensApp.tsx` is down to 457 lines. The page matched.
- **Pass 8, top bar and calendar card:** the top bar became `AppHeader`
  (`app/AppHeader.tsx`) and the calendar card with its toolbar became
  `CalendarCard` (`app/weekly-planner/CalendarCard.tsx`). The calendar
  view stays in the screen's state, so it still survives a trip to the
  Course Planner and back. `app/LoadLensApp.tsx` is down to 323 lines, and
  no file from the split is over 375. The page matched.
- **Left for later:** `app/LoadLensCoach.tsx` (531 lines) was never part
  of `app/LoadLensApp.tsx`, so T6 does not cover it; see the finding.

### T7. Split `app/CoursePlanner.tsx`

- **Status:** done, in seven passes (0 to 6). The second review, batched
  with T6's saving and state hooks, found no bugs and two gaps in the
  tests, now closed.
- **Done when:** it follows the same pattern as T6, and its saving uses
  `usePlannerPersistence` from T6 pass 5.
- **How each pass is checked:** all six checks, and the Course Planner's
  markup in the browser compared with the code before T7 in ten states
  (loaded, heatmap, more courses, the add, template, course, commitment and
  slot dialogs, a new weekly task, the Coach open). The server does not
  render the Course Planner, so the T6 page comparison does not cover it.
- **Pass 0, tests first:** `tests/rendered-ui-course-planner.test.mts`
  clicks through the Course Planner: the draft is saved, comes back after
  a reload and goes on Reset course draft; a sample commitment can be
  renamed and a student task removed; Ask LoadLens about this on a course
  opens the Coach on it; and a Coach change applies only on Apply and
  comes back out on Undo. On the code before T7 the tests passed and
  caught eight deliberate breaks, one per behaviour.
- **Pass 1, week views:** `CourseWeek` and `CourseWorkloadHeatmap` moved to
  `app/course-planner/`, with the layout constants and time formatting
  they share in `app/course-planner/calendar.ts`. `app/CoursePlanner.tsx`
  went from 1,190 to 908 lines. The markup matched in all ten states.
- **Pass 2, task dialog:** `CourseCalendarDialog` moved to
  `app/course-planner/CourseCalendarDialog.tsx`, the task draft and its
  conversions to `task-draft.ts`, the quick-start list to
  `task-templates.ts`, and the course meeting summary to `calendar.ts`.
  `app/CoursePlanner.tsx` is down to 627 lines. The markup matched in all
  ten states.
- **Pass 3, saving:** the Course Planner's own load and save effects gave
  way to `usePlannerPersistence`. The saved draft is built with `useMemo`,
  so the save timer restarts only when the chosen courses or the tasks
  change, and Reset course draft still clears the Coach's undo first.
  `app/CoursePlanner.tsx` is down to 596 lines. The markup matched in all
  ten states and the server page was unchanged. The tests caught three
  deliberate breaks: a restore that dropped the tasks, a saved draft that
  went stale when only the tasks changed, and saving under the weekly
  scope. The pass also spaced out the React import that T6 pass 6 left
  squeezed in `app/weekly-planner/useWeeklyPlanner.ts`.
- **Pass 4, Coach:** the Course Planner's side of the Coach moved to
  `app/course-planner/useCourseCoach.ts`, shaped like T6's
  `useWeeklyCoach`. It opens and closes the drawer, sends a message about
  the draft, and applies or undoes a confirmed change through
  `commitCourseCoachChange`, which the screen supplies. The screen now
  closes a course's or task's details before the Coach opens, as the
  Weekly Planner does. `app/CoursePlanner.tsx` is down to 467 lines. The
  markup matched in all ten states and the server page was unchanged.
  The waiting-time test in `tests/ai-time-budgets.test.ts` now also reads
  `app/course-planner/`, as it reads `app/weekly-planner/` since T6 pass
  2, and it fails when the new hook uses a fixed wait. The browser tests
  caught five deliberate breaks: details that stayed open, a Coach that
  opened without the course, an Apply that changed nothing, an Undo that
  changed nothing, and focus that did not come back to Ask LoadLens.
- **Pass 5, draft:** the chosen sections, the weekly tasks, what they add
  up to and their saving moved to `app/course-planner/useCourseDraft.ts`,
  shaped like T6's `useWeeklyPlanner`. Every change calls `onChange`
  first, which the screen uses to drop the Coach's undo. The screen keeps
  the view, the open dialog and the wiring, and is down to 375 lines. The
  Coach test now also checks that a change to the draft after Apply takes
  the undo away: it passed on the code before this pass and failed when a
  course toggle kept the undo. The markup matched in all ten states and
  the server page was unchanged. The tests caught five deliberate breaks:
  a toggle that kept the undo, a toggle that did nothing, an edit that
  added a new task instead, a delete that did nothing, and a reset that
  kept the draft.
- **Pass 6, page parts:** the course picker, the schedule card and the
  insights card moved to `CoursePicker`, `CourseScheduleCard` and
  `CourseInsightsCard` in `app/course-planner/`, each working out what it
  shows from the draft it is given. `app/CoursePlanner.tsx` is down to
  222 lines, and none of its parts in `app/course-planner/` is over 200.
  The markup matched in all ten states and the server page was
  unchanged. Three deliberate breaks were caught: a task chip that
  removed nothing and a quick-start task that opened nothing, by the
  browser tests, and a heatmap button that showed the schedule, by the
  markup comparison.
- **Second review (T6 passes 5 to 7 and T7 passes 3 to 5):** no bugs.
  It found two gaps in the tests: no browser test checked that the saved
  plan itself came back after a reload, and none checked that a render
  that changes nothing saves nothing. The saving tests of both planners
  now compare the save that follows a reload with the save before it, and
  the weekly one confirms a Canvas estimate as well as changing the rhythm
  before it reloads. Both check that switching to the heatmap and back
  sends no save. The new checks caught five deliberate breaks: a weekly
  restore that dropped the plan, the tasks or the drafts, and a saved
  snapshot rebuilt on every render in each planner.

### T8. Split the stylesheet

- **Status:** done
- **Done when:** `app/globals.css` holds only global rules and each feature has
  its own stylesheet. Tailwind is either used or its import is removed. The
  rendered pages look the same.
- **Result:** `app/globals.css` went from 3,451 lines to 612. It keeps the
  design tokens, the element defaults and the components that more than one
  feature uses. The header, the Weekly Planner, the Course Planner and the
  Coach each have their own stylesheet: `app/app-header.css`,
  `app/weekly-planner/weekly-planner.css`,
  `app/course-planner/course-planner.css` and `app/coach.css`, which
  `app/layout.tsx` imports in that order after `globals.css`. Every rule kept
  its text and its order within its file. A media rule whose selectors
  belonged to different features was split, so that each file's media rules
  come after the rules they override. Tailwind is now imported only for its
  reset (Preflight) and the theme values the reset reads, such as the font
  stack. The app writes no Tailwind classes, but Tailwind used to generate 17
  utilities from ordinary words in the source, `fixed` and `hidden` among
  them; those are gone. `tests/contextual-prompts.test.ts` now reads its CSS
  checks from `app/coach.css`.
- **Checks:** every rule of the old stylesheet is in exactly one new file, and
  the built CSS held the same 2,521 declarations, vendor prefixes included,
  until the Tailwind change. That change removed only the utilities, their
  `--tw-*` fallbacks and two theme values they used. No two rules that changed
  order set different values for one property on an element they both match,
  in any captured screen. The computed style and box of every element and
  pseudo-element matched in 20 screens at 5 widths, one on each side of every
  breakpoint, four of them new Coach screens (thinking, reply, proposal and
  applied); after the Tailwind change they matched apart from the removed
  custom properties. The server-rendered page and the Course Planner markup
  did not change. Two deliberate breaks showed up in that comparison: a
  narrow-screen rule left in `globals.css`, ahead of the rule it overrides,
  changed 11 screens at 700 pixels, and leaving out `app/coach.css` changed
  all 20 at 1280.

### T9. Browser flows

- **Status:** done
- **Done when:** two or three end-to-end flows run in CI: load the week, add a
  task, apply a Coach change.
- **Result:** each of the three flows has a browser test that CI runs with
  `pnpm test:rendered`. Loading the week is in
  `tests/rendered-ui-plan-with-ai.test.mts` and
  `tests/rendered-ui-saved-planner.test.mts`, and applying a Coach change in
  `tests/rendered-ui-coach.test.mts`, both from T5 and T6. Adding a task had
  no test, so `tests/rendered-ui-task-editor.test.mts` gained one: it adds a
  task through the Weekly Planner's task form, checks that a minimum block
  longer than the task stops the form, and that the task is planned in one
  90-minute block, saved as entered and back after a reload. It passed three
  runs in a row and caught four deliberate breaks: a form that added nothing,
  one that ignored "Can be split?", one without the minimum-block rule, and a
  reload that dropped the tasks the student entered. Writing it turned up a
  bug, now T12.

### T10. Planner-state storage shape

- **Status:** done. **Second reviewer.**
- **Done when:** owner and scope are separate columns with an index, old rows
  are migrated, and stale rows have a cleanup rule.
- **Result:** `planner_states` has `owner_id` and `scope` columns, whose
  primary key is the index, plus `opened_at`. Opening a plan sets
  `opened_at` at most once a day, and saving sets it every time. The owner
  chose the cleanup rule on a decision card: a plan nobody opens for a year
  is deleted. A daily Cron Trigger at 09:30 UTC, one of the five Workers
  Free allows, runs a new scheduled handler in `worker/index.ts`. It deletes
  up to 2,000 such plans a run and logs only the count. It waits a day past
  the year, because the open mark can lag by up to a day, so it never
  deletes a plan opened within the last year. Old rows keep their data: the owner id is the part of the key before the first colon,
  and a key with no owner part gets an empty owner id, which no browser has,
  so the cleanup removes it after a year. drizzle-kit 0.31.10 wrote SQL for
  this change that copies `owner_id` and `opened_at` from the old table,
  which has neither. SQLite in the tests refused it, and D1, which reads an
  unknown double-quoted name as text, would have stored the words
  `owner_id` and `opened_at` in every row. Migration 0005 is therefore
  hand-written in a `pnpm db:generate --custom` file, the only hand-written
  SQL in `drizzle/`. Migration 0006, generated after it, copies the finished
  table once more so that drizzle/meta records the new shape. The new
  `tests/migrations.test.ts` compares the tables the migrations build with
  that record, and it failed with 0006 removed. CLAUDE.md now says how to
  make such a change. On a database that already holds plans, 0005 and 0006
  each write about two D1 rows per plan, so past about 20,000 plans the pair
  passes the free 100,000 writes a day: check the count before migrating
  such a database.
- **Checks:** 14 new tests failed first: 5 on the migration of old rows, 7
  through the built worker, and the Cron Trigger in both Wrangler configs.
  Wrangler's local D1 applied 0005 and 0006 to a database with four old rows
  and split them as the tests expect, accepted the `PRAGMA` lines in 0006,
  and ran the open and cleanup statements. Lint 0, typecheck 0, 291 unit
  tests, build, 82 rendered tests, Coach evaluation 30/30. The tests caught
  14 deliberate breaks: opening that never marked a plan, opening that wrote
  every time, a save that did not mark it, a cleanup without the extra day,
  one without the batch limit, reads that ignored the owner, a worker
  without the scheduled handler, a failed run that ended as a success, a
  split that kept the colon, one that gave ":courses" an owner, a key of
  scope alone, no Cron Trigger, an hourly one, and a missing 0006.
- **Second review:** found no bugs. It showed that drizzle-kit's SQL would
  have run on D1 and stored wrong values rather than fail, which the notes
  now say, and that the year holds for each plan on its own, since the
  course draft loads only with the Course Planner. Following its points,
  opening a plan now reads first and writes the mark only when it is due,
  a failed mark no longer fails the load, and a reset with two browsers and
  both planners is tested. The two new tests caught three more breaks: a
  failed mark that failed the load, and a reset by planner alone or by
  browser alone. After the changes: lint 0, typecheck 0, 291 unit tests,
  build, 84 rendered tests. It also found a bug older than T10, now T13.

### T11. Accessibility and small-screen audit

- **Status:** done
- **Done when:** keyboard use in the week grid, colour contrast, screen reader
  labels and phone layout have been checked in a browser, and each problem is a
  new backlog item.
- **Result:** scripted checks in Chromium at 1280 and 390 pixels wide, of both
  planners, their dialogs and the Coach drawer; no screen reader session.
  Enter opens an item's editor from the grid and Escape closes every dialog.
  Every button, link and field checked has a name; the one clash is the known
  pair of "Ask LoadLens" buttons. Contrast was measured for 571 of the Weekly
  Planner's 643 pieces of text, all but those over patterned backgrounds, and
  202 of the Course Planner's 239. Four problems are new findings under
  "Findings not yet scheduled", marked "Found in T11": dialogs that leave
  keyboard focus behind them, grids that take hundreds of Tab presses, hour
  labels below the contrast minimum, and very small text on phones. The
  sideways scrolling of the Course Planner on phones, found in T8, now names
  its cause.

### T12. Give every added task its own id

- **Status:** done. Taken before T10, because the bug lost a student's task.
- **Done when:** a task added in the Weekly Planner never takes the id of a
  task already in the week, and a browser test shows that deleting one added
  task leaves another in place.
- **Found in T9:** the task form names a new task `manual-` plus one more than
  the number of tasks in the week. After a student adds a task and then
  deletes another, the next task gets the same id as the first one. In the
  built app, adding Task A, deleting Groceries and adding Task B saved two
  tasks named `manual-6`, and deleting Task B then removed Task A as well.
- **Result:** a new task is named `manual-` and the time it was added, moved
  on past any id the week already uses (`lib/loadlens/task-ids.ts`), the way
  the Course Planner names its tasks. The task form gets the week's ids
  instead of the task count. A new browser test adds a task, deletes
  Groceries, adds a second task and deletes it, then checks that the first
  one is still on the grid and saved; it failed on the old code and passes
  now, and unit tests cover the naming. Counting tasks again, as a deliberate
  break, failed the browser test. A week saved before the fix, for example
  in the public demo, may already hold two tasks with one id; nothing
  repairs it, and deleting one of the pair there still removes both.

### T13. Do not save over a plan that failed to load

- **Status:** done. Found by T10's second review; the bug is older than T10.
- **Why:** `app/usePlannerPersistence.ts` starts saving after the first load
  even when that load failed. The planner then shows the sample week and,
  350 ms later, saves it over the student's saved plan, so one failed request
  can replace a saved week or course draft. It also makes T10's migration
  risky to deploy: whichever goes first, the worker or the migration, a page
  loaded in between can save the sample over a migrated plan.
- **Done when:** after a failed load the planner saves nothing until a load
  succeeds, tells the student that their saved plan did not load, and a
  browser test shows that no save follows a failed load. Until then, migrate
  a database that holds plans right after deploying the worker, at a quiet
  hour.
- **Result:** `usePlannerPersistence` saves only after a load succeeds. After
  a failed load the new status `load-failed` keeps the sample on screen, and
  the top bar or the Course Planner's storage bar says "Saved week did not
  load. Changes are not saved; reload to try again." (or "Saved draft").
  The next load tries again: a reload, or for the course draft, opening the
  Course Planner again. `ready` still turns true, because the Weekly Planner
  waits on it before it asks for an AI plan. Reset still deletes the saved
  plan, as the way out of a load that keeps failing (Claude's choice); if
  that delete fails too, the status keeps saying that nothing is saved. The
  course bar's "kept after refresh" note hides while nothing is saved. Four
  browser tests fail a plan's load in a fake D1 (`withFailingPlanReads`):
  each planner shows the message, saves nothing after a change that differs
  from the saved plan, and shows the saved plan again once a load works;
  Plan with AI still answers; and a failed Reset keeps the message. The
  first three failed on the old code at the message, and a probe on the old
  code saw the sample saved over the week. On screens up to 640 pixels wide
  the week's status and Reset now take their own row under the planner
  switch: the longer message covered the LoadLens name, and so did "Changes
  saved" before (66 pixels at 390). The top bar is 43 pixels taller there.
  With T13, a page whose load fails while the worker and the migration are
  out of step saves nothing, which was the risk behind the advice above.
- **Checks:** lint 0, typecheck 0, 291 unit tests, build, 88 rendered tests,
  Coach evaluation 30 of 30. Deliberate breaks: saving after a failed load
  failed the three save checks; the old `error` status failed all three at
  the message; turning `ready` true only after a successful load failed the
  Plan with AI test; reporting `error` after a failed Reset failed the new
  Reset test. In Chromium from 320 to 1280 pixels wide, the top bar's
  status, Reset and the LoadLens name never overlap, in either state.
- **Second review:** no logic bugs. Fixed from it: the message overlapped the
  name on phones; the status dot shrank beside a wrapped message; the wrap
  rule moved from `globals.css` to `app-header.css`, so the Course Planner's
  bar no longer wraps; the course test's change matched the saved draft;
  the fake D1 failed the read after a save as well; a failed Reset said
  "Storage unavailable"; the labels gained a next step; `docs/ux.md` lists
  the state. Two new findings below.

## Phase 5. Product

Branch `loop/phase-5-product`. Several items here involve product choices, so
expect more gates.

### P1. Real dates and time zones

- **Status:** done, in six passes, one commit each. What P1c takes along
  awaits the owner's confirmation.
- **Done when:** the planner opens on the current week in the browser's time
  zone, date arithmetic is zone-aware across a daylight saving change, and the
  mock week is behind a "Load demo week" control.
- **Found when specifying:** the Weekly Planner shows only September 14 to 20,
  2026: the grid, the heatmap and the routines read the fixed demo dates, and
  the screens, date inputs and routines read times in `America/Chicago` or
  with a written `-05:00` offset. The engine already takes the time zone from
  the week's settings, and a saved week keeps its settings, so its time zone
  and dates travel with it.
- **P1a. The screens follow the week.** Zone-aware helpers turn a local date
  and time into an instant and back, and give a week's dates; tests cover both
  United States daylight saving changes, a half-hour zone and a southern
  zone. The grid, the heatmap, the lists, the date inputs, the routines and
  the study hours take their dates and time zone from the week's settings.
  Done when the demo week looks and plans exactly as before, and a week
  across a daylight saving change keeps every item at its local time.
  **Done.** `lib/loadlens/zoned-time.ts` does the conversions,
  `planner-week.ts` the week and its study hours, `routines.ts` the routines
  (out of `fixtures.ts`) and `date-inputs.ts` the form fields; none of them
  names a zone. The demo week is unchanged: twelve screens of the built app,
  the AI plan request and the last save are identical before and after, with
  the browser in Chicago and in Tokyo. `tests/scheduler-clock-change.test.ts`
  moves the demo week to both 2026-27 changeover weeks, with work on the
  Sunday, and gets the ordinary week's plan and AI choices at the same local
  times. `tests/rendered-ui-week.test.mts` opens, edits and saves a New York
  week across the fall change in a Chicago browser. Two older mistakes went
  with the old code: a campus event moved to 7 PM or later put its commutes
  on the next day, because its saved time is the next day in UTC, and an
  item that ran past midnight ended early on the calendar.
  Checks: lint 0, typecheck 0, 314 unit tests, build, 89 rendered tests,
  Coach evaluation 30 of 30. Fourteen deliberate breaks: twelve failed a
  test at once, and the other two (the week taken from the UTC date, the
  accessible list in Chicago time) showed two gaps in the tests, closed
  since, and then failed too.
- **P1b. A new student starts on the current week.** With no saved week, the
  planner opens on the current week in the browser's time zone, from the next
  quarter hour on, or on the next week once Sunday's study hours are over.
  The week has no tasks or events of its own, only the built-in meals, and a
  card on it offers "Load demo week". Done when:
  - a task added midweek gets no block before the week's start, and the task
    form and the free slots start there too;
  - neither the server nor the browser shows any week until the saved one has
    loaded, turned out not to exist, or failed to load, for which it has ten
    seconds;
  - "Load demo week" shows only while the week is empty, so it never replaces
    a student's work, and "Sample data" shows only with sample data;
  - Reset weekly data returns to the current week, and asks first when it
    would delete a student's own week or one that did not load;
  - Plan with AI is off while there is nothing to plan, since it would cost a
    request;
  - a saved week opens as it was saved.

  **Done.** `lib/loadlens/starting-week.ts` builds both starting weeks, and
  `app/weekly-planner/StartingWeek.tsx` holds the card and the notice shown
  while a week loads. The server now renders only that notice, since it knows
  neither the student's date nor their time zone, so the checks of the first
  page's HTML moved to the demo week in a browser. The browser tests click
  "Load demo week" first, as most of them need its classes and tasks. A new
  test held the saved week back halfway through and showed that the ten
  seconds covered only the start of an answer; now they cover all of it. The
  AI plan request moved to a file of its own, which keeps the planner's hook
  under 400 lines.
  Checks: lint 0, typecheck 0, 323 unit tests, build, 95 rendered tests,
  Coach evaluation 30 of 30. Eighteen deliberate breaks: seventeen failed a
  test at once, and the other (the "records are sample data" sentence on a
  student's own week) showed a gap in the tests, closed since.
- **P1d. A replan keeps the work that has started.** Found when specifying
  P1b. A replan rebuilds the whole week, so on Wednesday it can move Monday's
  work, place a new task on Tuesday, or call a task missed because its
  deadline has passed. P1b avoided the last two for a new week by starting its
  settings at the current quarter hour, but then the Coach refuses to change
  any task that could start before it. So the settings describe the whole week
  again, and the time of a replan is an input of its own. Done when, in every
  week but the demo's:
  - a block that has started stays where it is and counts as done, and nothing
    new is placed before now or beside a block in progress;
  - only what is left of each task is planned, so a finished task is neither
    planned again nor missed, and what is left of a split task still divides
    into blocks;
  - today's started work counts in today's load, so that replanning several
    times a day does not pile the week onto today;
  - the AI gets only what is left and its plan keeps the started blocks too,
    and no request is spent when nothing is left;
  - the Coach's preview, the change it applies and Undo keep the started
    blocks, also when Undo brings a deleted task back;
  - the free slots and the task form start now, and move on while the page is
    open;
  - a replan before the week starts, and any replan of the demo week, gives
    the same plan as before.

  **Done.** `lib/loadlens/replan.ts` divides a week at a given time into the
  blocks that have started and what is still to plan, and puts both back
  together. The planner, the AI request, the Coach's preview, the change it
  applies and Undo all go through it. The AI route and the prompts are
  unchanged: the route gets a smaller week. A test replans 40 random weeks
  again and again until they are over, with a task growing at every step, and
  checks after each replan that nothing started has moved, that nothing new
  lies in the past or beside a block in progress, and that no minute is
  planned twice or lost. Without today's started work in today's load, a
  replan every hour of a Wednesday put 13 hours of work on it; with it, the
  day stays at the 5 hours first planned.
  Checks: lint 0, typecheck 0, 335 unit tests, build, 100 rendered tests,
  Coach evaluation 30 of 30. Thirty-five deliberate breaks, each failed a
  test.
- **P1e. The numbers and the AI know what time it is.** Split off P1d. The
  numbers on screen describe the moment the plan was made, so on Wednesday the
  breathing room still counts Monday's, and the Coach compares it with a plan
  made now. Done when, in every week under way but the demo's:
  - the verdict, the numbers, the review cards and the card beside the title
    cover what is still ahead, and follow the clock while the page is open;
  - they are the numbers of a replan that moves nothing, for an AI plan too,
    so they do not jump when the week begins;
  - the Coach's facts and both sides of its preview are measured at the same
    moment, and its context says what time it is;
  - the task parser is told the time as well, and "starting today" is not
    refused because midnight is over;
  - passing time saves nothing and makes no Coach proposal stale;
  - every plan, and what the Coach is told about the demo week, stay the same.

  **Done.** The scheduler's measuring code became `measurePlan`, and
  `planAsOf` runs it again over the rest of a week. 165 weeks got the same
  plans and AI contexts as before, and 248 AI plans, most with a block moved
  to another legal time, already had the numbers that `measurePlan` gives.
  The browser tests now set one time for the page and the server. The server
  used to keep the real time, so one of the new tests would have passed only
  on the day it was written. The browser suite also passes with the calendar
  moved 200 days on.
  The prompts are unchanged. What is new to the model is the `currentTime`
  field, the fact with the work still ahead, and midweek values in the other
  facts. The next live check should look at how it uses them.
  Checks: lint 0, typecheck 0, 346 unit tests, build, 104 rendered
  tests, Coach evaluation 30 of 30. Thirty-seven deliberate breaks:
  thirty-five failed a test at once, and the other two (an evening without
  work as the lightest day, and the numbers on the plan review) showed gaps
  in the tests, closed since.
- **P1c. A new week for a returning student.** When the saved week has
  ended, the planner opens on the current week, copies class and work events
  to the same weekday and local time, keeps tasks still due, and leaves past
  one-off events and overdue tasks behind. This is Claude's choice, awaiting
  the owner's confirmation. Done when:
  - it holds after any time away and across clock changes, in the saved week's
    own time zone, and changed meals and commutes come along too;
  - no minute of a task that is still due is lost or planned twice: started
    work counts as done, and the rest comes along;
  - the planner says what came along and what stayed behind;
  - a week that ends while the page is open stays until the student starts the
    new one, and an AI plan request or an Undo of the old week cannot reach it;
  - the demo week never ends.

  **Done.** `newWeekAfter` builds the new week from the saved one, and the next
  save replaces the old week, so what stays behind is gone after that. A test
  follows 60 random weeks with a new one, up to six months later, and accounts
  for every task and event. Rereading the code found a gap before the review
  did: a shift late on Sunday had not begun when the next week opened at 9 PM,
  so it stayed behind and was missing from the next Sunday. It now comes along.
  The card's title, its five lists and its hint are new wording for the owner
  to read.
  Checks: lint 0, typecheck 0, 358 unit tests, build, 108 rendered tests,
  Coach evaluation 30 of 30. Thirty-two deliberate breaks, each failed a
  test. One of them first hung its test for good: the waits in the browser
  tests took their deadline from `Date`, which stands still in a test that
  sets the time. They now share one wait that does not.
- **P1f. What the second review found.** A second reviewer went through P1a to
  P1e with scripts of its own. It followed 340 random planners in nine time
  zones over about 930 new weeks, and compared 1,500 plans with those of the
  old scheduler. The dates, the handover and the plans held; it found ten
  things around them. Eight are fixed here:
  - A task with its deadline before its start went into the week, and nothing
    could be planned from then on. The form refuses it now, and the planner
    stores a change only once there is a plan for it.
  - A student whose last view was the Course Planner got the new week behind
    it, and never read what stayed behind. The ended week now waits for them.
  - A tiny request for five years of planning took seconds of CPU time before
    any limit was checked, and so did one that repeats a study window 200
    times. The routes refuse more than seven days, and the scheduler and the
    AI context go through each quarter hour once. The costliest request found
    now takes a tenth of a second.
  - One space at the end of a name made every Coach change "stale", after the
    request was paid for.
  - An Undo that came late counted the deleted task's work as done even while
    other work had its time.
  - In a week that is over, the Coach and the task form spent requests that
    could only fail. They send none now.
  - A week with only a changed meal counted as empty, so **Load demo week** and
    Reset dropped the change without asking.
  - A changed commute could land on another trip in the next week, and a ride
    changed back stayed fixed while its event moved.

  The other two are P17 and the finding about a shift that ends between 2 and
  3 AM. The fix planned for that one was dropped: the saved event cannot tell a
  2 AM end from a 3 AM one, so it would have shortened real 3 AM shifts.
  Checks: lint 0, typecheck 0, 367 unit tests, build, 113 rendered tests,
  Coach evaluation 30 of 30, and the same plan and AI context as before for
  600 random weeks. Thirty-eight deliberate breaks: thirty-seven failed a test
  at once, and the other (changing one meal back dropped the other changes)
  showed a gap in a test, closed since.

### P2. Calendar parser

- **Status:** done
- **Done when:** an iCal parser turns events and deadlines into Imported Items,
  with tests for recurring events, time zones and malformed files.
- **Result:** `readCalendar` (`lib/loadlens/calendar-file.ts`) reads the format in
  `ical.ts` and repeating events in `repeat-rule.ts`, in the browser and without
  a new dependency. ical.js 2.2.1, the usual library, was tried first: it never
  returned from a rule that no date can meet, refused a whole file for one bad
  line, and weighs 78 KB. The reader follows the source code of Canvas, whose
  feed writes an assignment due at 11:59 PM as an all-day event. It was compared
  with two independent Python libraries: no difference in 12,000 random repeat
  rules (dateutil), nor in 1,500 random calendars with 7,984 events in five time
  zones (recurring-ical-events), after the first run found one bug, an all-day
  event that ended a day late when the clocks changed. 40,000 damaged files
  raised no error, and 12 MB with 20,000 events took 1.3 s. Lint 0, typecheck 0,
  414 unit tests, build, 135 rendered tests, Coach evaluation 30 of 30. Of 31
  deliberate breaks 30 were caught; the other changes nothing that shows.

### P3. Canvas calendar feed

- **Status:** done, with the link kept only in the student's browser. The owner
  then chose the database (2026-12-24), which P25 builds.
- **Done when:** a student can connect a Canvas calendar feed, review the
  imported items and confirm them before they enter the plan.
- **Result:** a student pastes the link from Canvas's Calendar Feed into the
  import dialog, which reads the calendar and offers what it holds, as for a
  file. From then on **Update from Canvas** reads it again as the dialog opens.
  What the student left out or deleted is offered without a tick until Canvas
  moves it. The link stays in the browser and is never shown again. The server
  uses it for one request, follows it only to a Canvas calendar, and keeps
  neither the link nor the calendar.
- **Not tried against a real Canvas,** which this environment cannot reach. The
  rules for links and calendars come from Canvas's source code. Canvas also
  recommends that a client names an address to write to; LoadLens sends only the
  name `calendar-import/1.0`, since the address would be the owner's.
- **Second reviewer:** yes, in the batch at the end of the phase.
- **Checks:** lint 0, typecheck 0, 452 unit tests, build, 145 rendered tests,
  Coach evaluation 30 of 30. All 60 deliberate breaks were caught, five of them
  only after their tests were made stricter.

### P4. Calendar file upload

- **Status:** done. Built before P3, which sends its feed through the same check.
- **Done when:** an uploaded `.ics` file goes through the same parser and the
  same confirmation step.
- **Result:** **Import calendar** reads a file in the browser and offers what it
  holds for the week, ticked at first where that is safe (see the data model for
  the rules). What the student takes becomes Fixed Events and drafts; the rest
  is sent nowhere. A second import offers only what is new or what the calendar
  has moved, and leaves alone what the student moved. Imported items can be
  deleted, and the Coach reads but does not change them. The rules are in
  `lib/loadlens/calendar-import.ts`, and the dialog in
  `app/weekly-planner/CalendarImport.tsx`.
- **Checks:** lint 0, typecheck 0, 431 unit tests, build, 141 rendered tests,
  Coach evaluation 30 of 30. All 49 deliberate breaks were caught, three of
  them only after their tests were made stricter.

### P5. Disclosure and opt-in

- **Status:** done. The owner approved the wording on December 25, 2026. An AI
  Notice and an AI Consent in the glossary.
- **Why:** a student's own week can hold their classes, shifts and Canvas
  deadlines. Until now the first press of an AI button sent them to a model
  without a word about it.
- **Done when:** no student data reaches a model before the student has seen
  what is sent and opted in.
- **Scope:** every feature that asks a model: **Plan with AI**, the Coach in both
  planners, and the task parser. All else works without an answer.
- **Design:** the first use of any of them shows one AI Notice, which names what
  each feature sends, who receives it and how long they keep it. **Turn on AI**
  then does what the student wanted; **Not now** changes nothing. A card at the
  end of both planners shows the notice again and turns AI off.
  - The browser keeps the answer. Each AI request names the notice that the
    student agreed to, and `admitAiRequest` refuses, before it counts anything,
    a request that names none or another one. So a page that forgets to ask, or
    one that is older than the notice, sends nothing on.
  - A notice is known by the version of its text and by who receives the data. A
    new provider or fallback therefore asks again.
  - Without a provider key nothing can reach a model, so nothing is asked.
- **Result:** the notice opens over the page, also over the task form, which keeps
  what the student wrote. A test sends every feature's request to a stand-in
  provider and compares the fields that arrive with a list, so a new field cannot
  slip past the notice. ADR 0005 records the decision, and where the providers say
  how long they keep data. Lint 0, typecheck 0, 494 unit tests, build,
  168 rendered tests, Coach evaluation 30 of 30. 30 of 31 deliberate breaks are
  caught, and the last one changes nothing that a student can see.
- **Second reviewer:** yes, in the batch at the end of the phase.

### P6. Syllabus intake

- **Status:** done. Offer and Syllabus Reading in the glossary. Not yet tried
  with a live model, which costs money.
- **Why:** most courses name their deadlines in a syllabus, often before Canvas
  holds any of them.
- **Done when:** a pasted or uploaded syllabus yields task drafts, and each
  draft needs the student's confirmation. Syllabus text is treated as untrusted
  input.
- **Design, input:** only text goes to the model. The browser takes it out of a
  PDF itself, with Mozilla's pdf.js, which loads only when a student chooses a
  PDF. The text lands in the field where a student can also paste it, so they
  see what will be sent and can take parts out. A PDF sent whole would cost
  several times as much, since the model gets a picture of each page, and its
  megabytes do not fit into the 10 ms of CPU of a request on Workers Free. At
  most 50,000 characters at once, which is about 17 full pages.
- **Design, answer:** the model names the course and, for each deadline, the
  work, the day, the time if there is one, and the words of the syllabus that say
  so. The code decides: it drops an entry without a real day in the coming year,
  counts what is over, and looks the quoted words up in the text. An entry starts
  with a tick only when those words are there and name that day, by its number
  and with no other weekday. A likely double of what the planner holds gets no
  tick either.
- **Design, planner:** what the student ticks becomes a draft, for the whole
  term, and waits for an estimate like an imported deadline. An exam becomes time
  to study, due when the exam starts, or the evening before when the syllabus
  gives no time. Drafts that are due after next week are folded away, and they
  no longer count toward the 100 events and tasks that a calendar may bring a
  week to.
- **Result:** **Read a syllabus** stands beside **Import calendar**, and only
  where an AI model is set up. The dialog has two steps: the text, then the
  deadlines with the words that they come from. The AI Notice names the new
  feature, so every student is asked again. A full planner grew, so a save may now
  hold 400,000 bytes. A browser test goes from a real PDF to the drafts. Lint 0,
  typecheck 0, 522 unit tests, build, 179 rendered tests, Coach evaluation 30 of
  30. 72 of 73 deliberate breaks are caught; the last one was in a check that
  could not matter, and the check is gone.
- **Left out:** Word files (their text can be pasted), exams as fixed events, and
  a new version of a syllabus replacing the days of the old one: a deadline that
  moved is offered as a new one, with a note that it may be a double. A PDF in
  Chinese, Japanese or Korean may give no text when its fonts rely on character
  maps that pdf.js would have to load.
- **Second reviewer:** yes, in the batch at the end of the phase.

### P7. Export and import

- **Status:** done, one file per planner. A Planner Copy in the glossary.
- **Why:** a plan belongs to one browser. A student who changes to another one,
  or whose cookies are cleared, cannot open it again.
- **Done when:** a student can save their plan to a file and load it again.
- **Scope:** what a planner saves on the server, and nothing else: no Coach
  conversation, and no link to a Canvas calendar, which is a secret.
- **Design:** the browser writes and reads the file, the server sees neither. A
  loaded copy replaces what is on screen and is then saved like any change. It
  asks first when that is the student's own work. A file can be damaged or made
  by hand, and what it holds is stored, so every value is checked with the
  parsers of the Coach route. A copy is read back before it is saved, since one
  that does not load again is worse than none.
- **Result:** both planners end in a card with **Save a copy** and **Load a
  copy**. A test changes each value of a file in turn to one that does not
  belong there, and shows and replans every week that the reader still takes.
  It found two values that broke the week after: a time of an import that is no
  time, and a calendar's ID that ends in a date that does not exist. Lint 0,
  typecheck 0, 466 unit tests, build, 153 rendered tests, Coach evaluation 30 of
  30. All 43 deliberate breaks are caught.

### P8. Local plan first, then the AI plan

- **Status:** done, in one commit with P10, which changes the same screen and
  the same answer of the model. Not yet tried with a live model, which costs
  money.
- **Why:** recorded requests took 41 to 60 seconds. The student has to be able to
  work meanwhile, and to see at once which plan is on the calendar.
- **Done when:** a valid local plan shows at once and the AI plan replaces it
  when ready, with a clear marker. Time to the AI plan is tracked against a
  20 second target.
- **Design, screen:** the plan on screen stays until the AI plan has passed every
  check. A marker above the calendar says that an AI plan is on its way, then
  how many blocks it starts at another time, and each of those blocks carries a
  mark. A request that brings no plan changes nothing: an AI plan from before
  stays too, where the local plan used to replace it.
- **Design, wait:** the model returns only a start for each block. It no longer
  writes about its plan, which took part of the time and got valid plans turned
  down for a word such as "one". P10 says what that text said, from facts.
- **Design, tracking:** one `ai_plan` line in the usage log for each request that
  reached a model: how long it took, whether a plan was ready within
  20 seconds, how many attempts it took, and a code for each one turned down.
- **Result:** the marker stands above the calendar and is read out by a screen
  reader. A change to the week drops a running request and says so, so an answer
  never lands on a week it was not made for. The prompt is version 26 and one
  constant text, so all of it can come from the provider's cache. Whether that
  brings the wait under 20 seconds shows only the live run (S9).
- **Left out:** streaming the plan block by block. A plan is checked as a whole,
  so a part of it could not be shown as valid.
- **Second reviewer:** yes, in the batch at the end of the phase.

### P9. Preferences the AI plan can win on

- **Status:** done. Wish in the glossary, and ADR 0007. Not yet tried with a live
  model, which costs money.
- **Why:** an AI plan was held to the local plan's busiest day and spread, so it
  could hardly ever be better in a way that a student cares about.
- **Done when:** a student can state preferences in words, the validator keeps
  every hard rule and scores the plan on those preferences.
- **Owner's choice (2026-12-24):** to meet a wish, a plan may make the busiest day
  up to 2 hours busier. The wishes LoadLens knows are light or free days, no
  work before or after a time, and a time of day for a task.
- **Design:** the model reads the wishes out of the words, each with the passage
  that says it, and the code measures the minutes of work that go against each. A
  plan that serves them worse than the local plan is turned down, and only one
  that serves them better may use the 2 hours. The comparison of P10 shows each
  wish with what LoadLens measured and the result of both plans, since code can
  not tell whether a model read the words well.
- **Result:** the field **Your wishes for the plan** above the calendar, folded
  away and only where an AI model is set up. What a student writes is saved with
  its week and stays out of the next one, because it is mostly about days of that
  week. It is part of a saved copy. The schedule prompt is version 27: it explains
  the kinds of wishes, all its times are local, and a test holds its worked example
  against the real context and validator. The AI Notice names the wishes, so its
  version went up and every student is asked again.
- **Choices to confirm:** a light day holds at most 1 hour of work. The morning
  ends at 12 PM and the evening begins at 5 PM. Work that has started does not
  count for a wish.
- **Found on the way:** the planner took 36 ms for each letter typed in a full
  week, and a slow phone 200 ms, because it showed the whole week again. The field
  now keeps the words until the student pauses.
- **Second reviewer:** yes, in the batch at the end of the phase.

### P10. Show the difference

- **Status:** done, in one commit with P8. Plan Comparison in the glossary, and
  ADR 0006.
- **Why:** the model described its own plan, and LoadLens could only forbid it
  words. A student wants to know what is different, and whether that is better.
- **Done when:** the AI plan appears beside the baseline with what moved and
  why, built only from validated facts.
- **Design:** LoadLens compares two plans that have passed the same checks: the AI
  plan, and the local plan of the same week at the same moment. That one is not
  saved, since the scheduler can make it again. A small table holds the numbers of
  both. Below it stands each block that starts at another time, with both times
  and what that changes: the preferred hours, the work rhythm, the busiest day,
  or else sooner or later. **Use the local plan** goes back to it without asking a
  model.
- **Takes in:** S5, S6 and S7, which concern the same text and the same slots, and
  two findings: the AI plan's own measuring code, and the warning in the log
  that can name a student's tasks.
- **Result:** `lib/loadlens/plan-comparison.ts` finds the moves, and a property test
  over 60 random weeks checks that they turn the local plan into the AI plan. The
  moved blocks carry a mark in the calendar and words in the list. The AI's own
  explanation, its quality score and the word list are gone, and a saved week or a
  copy from before loads without them. Lint 0, typecheck 0, 534 unit tests, build,
  183 rendered tests, Coach evaluation 30 of 30. All 43 deliberate breaks are
  caught, one of them only after a test was sharpened.
- **Second reviewer:** yes, in the batch at the end of the phase.

### P11. Coach waiting state and first-run experience

- **Status:** done. Setup Guide in the glossary.
- **Why:** the Coach showed three dots for up to 35 seconds, with the message
  field locked and no way back. An empty week showed one card with three buttons
  and the verdict **Feasible**, which says nothing about a student's week.
- **Done when:** the Coach shows progress while it works, and a student with no
  data is guided through courses, weekly rhythm and calendar import.
- **Result, Coach:** it counts the seconds, names the longest wait after 10 of
  them, and has a **Stop** button that ends the model call too. The student can
  write on meanwhile. The session holds the request itself, so New conversation
  and the other planner cannot mix answers up.
- **Result, first run:** the Setup Guide on an empty current week, with four steps
  that tick as the week fills. The verdict says **Not known yet** until then, and
  the Coach's card beside the title waits for a week that holds something. Lint 0,
  typecheck 0, 563 unit tests, build, 192 rendered tests, Coach evaluation 30 of
  30. All 37 deliberate breaks are caught.
- **Choices to confirm:** the calendar comes before the classes, since an import
  often brings them. A fourth step leads to the first task, without which there is
  no plan to look at. The guide stays until the student closes it, and an empty
  week cannot close it. The AI Notice stays where an AI feature is first used (P5)
  and is no step here.
- **Left out:** streaming the Coach's answer. It holds a proposal and facts that
  LoadLens checks before it shows any of it, so there is nothing to show earlier.
- **Found on the way:** the focus was lost with **Load demo week**, **Start the
  new week** and **Got it**, which now hand it to the week's title.
- **Second reviewer:** yes, for the cancelled requests, in the batch at the end of
  the phase.

### P12. Optional sign-in

- **Status:** done, with Google sign-in, which the owner chose (2026-12-24). It
  shows once the owner has created a client at Google (H14, and QUICKSTART.md for
  a local one). ADR 0008. An Account and a Sign-in in the glossary.
- **Why:** a plan belongs to one browser's cookie. A student who plans at home
  cannot see it on their phone, and a cleared browser loses it.
- **Done when:** a student can keep a plan across browsers.
- **Checks:**
  - After a sign-in, what this browser had saved in both planners and its Canvas
    link are in the account, and another browser with the same sign-in opens them.
  - A plan of the browser never takes the place of one in the account, or the
    other way round, unless the student says so.
  - Signing out leaves nothing of the account in the browser. The student can end
    the access of every browser, and delete the account with all that is in it.
  - No cookie that names an owner opens an account, and neither does a sign-in
    that another browser began, or an ID token that is meant for something else.
  - The database holds the id of the Google account, no name and no email
    address, and a sign-in only as a hash.
  - Without the settings for Google nothing speaks of accounts, and all else works
    as before.
- **Design, server:** `/api/account` takes the page's forms and
  `/api/account/callback` the browser that comes back from Google
  (`lib/server/account.ts`, `google.ts`, `sign-in.ts`). Two tables, `accounts` and
  `sign_ins`. An account has an owner ID like a browser's, so nothing changed in how
  plans, revisions and the Canvas link are stored: `ownerOf` says whose they are.
  Cookies moved into `lib/server/cookies.ts`. The daily job deletes accounts and
  sign-ins that nobody has used for a year.
- **Design, page:** the server draws the page with the account's address, or
  without one. A link in the top bar leads to a card at the end of both planners. A
  plan that this browser kept beside the account's is a card above the planner. When
  the browser's account changes, the page forgets what the browser remembered for
  the student before, and other tabs load again.
- **Choices for the owner to confirm:** a sign-in lasts a year from the last visit;
  the account's plan is the one on screen when there are two; the address is only in
  the browser; signing out turns AI off in that browser and a first sign-in leaves it
  as it was; the AI limits still count browsers and addresses; the words on the card.
- **Result:** the whole way also ran in Cloudflare's own runtime (workerd) over
  https, with a stand-in for Google, where the cookies carry the `__Host-` prefix.
  Nobody has tried it with the real Google yet, which takes the owner's client.
  Lint 0, typecheck 0, 577 unit tests, build, 199 rendered tests, Coach evaluation
  30 of 30. All 80 deliberate breaks are caught, eight of them only after the tests
  were made stricter.
- **Second reviewer:** yes, in the batch at the end of the phase.

### P13. Add, change and delete fixed events by hand

- **Status:** done. Found when specifying P1b.
- **Why:** the Weekly Planner can add only flexible tasks. A class or a work
  shift comes from the demo week or from the Coach, so a student who starts
  on an empty week has no free way to enter one before P2 to P4. Since P1c
  every class and shift comes along into the next week, and one that has ended
  for good can be removed only through the Coach.
- **Done when:** a student can add an event with its title, day, times, kind
  and place, and delete one of their own, with no AI.
- **Result:** **+ Add event** opens a form for a title, one or more days, a
  start and an end, a kind and a place, so a Monday, Wednesday and Friday class
  is one form and three events. The rules are in `lib/loadlens/event-form.ts`.
  An event the student entered has a **Delete event** button in its editor;
  sample events, meals and commutes have none, as with tasks. In a week that is
  over the form says that a class or shift comes along into the new one. Lint 0,
  typecheck 0, 388 unit tests, build, 134 rendered tests, Coach evaluation 30 of
  30. Of 13 deliberate breaks 11 were caught at once. One showed that no test
  took back a chosen day, which one does now, and the other that the code which
  cleared a deleted item from the Coach did nothing, since opening the Coach
  checks its item anyway; that code is gone.

### P14. Plan next week before it starts

- **Status:** done, with the current week and one after it. Next Week in the
  glossary. Found when specifying P1b.
- **Why:** the planner opens on the current week until Sunday's study hours
  end, and many students plan the coming week on the weekend.
- **Done when:** a student can switch to next week, plan it, and still find
  the current week.
- **Scope:** the current week and the one after it, with everything the planner
  does for a week. No further weeks, and no plan across both.
- **Design:** next week starts as a Week Handover would start it if the current
  plan is followed to its end: with the classes, the work shifts, and the work
  that the current week has no time for. Looking saves nothing. With the first
  change next week becomes the student's own, in the same snapshot as the
  current one (`nextWeek`), so one save and one revision cover both. Then the
  work that moved is taken out of the current week, whose blocks all stay, so no
  work is planned twice or lost. Deadlines without an estimate belong to both
  weeks. Once the current week is over, the planned one takes its place, with
  what was left over since.
- **Considered:** one list of tasks for both weeks would let a change in next
  week replan the current one, and two independent copies would plan the same
  work twice.
- **Result:** **This week** and **Next week** above the dates switch between the
  two. For 60 random weeks with too much to do, tests check that no work is lost
  or planned twice, that the current week keeps every block, and that next week
  opens later exactly as it was planned. A planner file, Reset and the calendar
  import cover both weeks. The limit of a save went from 150,000 to 300,000
  bytes, since two weeks of 100 items take 134,000. Lint 0, typecheck 0, 480
  unit tests, build, 159 rendered tests, Coach evaluation 30 of 30. All 52
  deliberate breaks are caught, one of them only after a test case that broke
  the wrong rule was put right.

### P15. Plan a week in a quarter of the time

- **Status:** done. Found when specifying P1d, whose tests plan thousands of
  weeks.
- **Why:** building one plan of the demo week took 29 ms, and Workers Free
  allows 10 ms of CPU time per request. Seventy percent of it went into making
  a new date formatter for each quarter hour, only to read its local date.
- **Done when:** planning makes no formatter per quarter hour, and every plan
  stays the same.
- **Result:** the scheduler and the AI planning context read local dates and
  times through `lib/loadlens/zoned-time.ts`, which keeps one formatter per
  time zone, and their own copies of that code are gone. A plan of the demo
  week takes 7 ms and an AI planning context 13 ms on the development machine.
  The plans and AI contexts of 165 weeks, 150 of them random and 15 across
  five time zones, are identical before and after. H14 still measures the
  routes on Cloudflare.

### P16. A tab left open cannot overwrite newer work

- **Status:** done, waits for its second review. Found when reviewing P1c.
- **Why:** every tab saves its whole planner and the last save wins. A tab left
  open since last week, once the student changes anything in it, puts the old
  week back over the new one that another tab has saved since, and the work in
  the new one is lost. Tried in the built app, and the Course Planner saves the
  same way.
- **Done when:** a save that is based on an older state than the stored one is
  refused, the planner says so and offers to load the newer state, and a single
  open tab never sees this, also after a save whose answer was lost.
- **Result:** every save names the page that sent it, that page's count of
  saves, and the stored save it replaces (migration 0007). The server changes
  the row only when it knows that save or it is an earlier one of the same
  page, and answers 409 otherwise, so neither an old tab nor a save that
  arrives late can replace newer work. A reset follows the same rule, so an old
  tab that shows an empty week cannot delete a week planned since. A refused
  page saves nothing more and shows a notice that stays in view, with **Load the
  newer week** or **Load the newer draft**.
  Two things had to change for tabs side by side: a planner now saves only what
  differs from the stored state, not once after every load, and which planner
  is on screen moved from the saved week to the tab, because switching to the
  Course Planner would have outdated every other tab. As a side effect, a visit
  that changes nothing stores nothing, and **Reset can lose to a pending save**
  is fixed: a reset drops the save that waits and lets one on its way arrive
  first. The saving logic is now `lib/loadlens/planner-store.ts`, with tests of
  its own.
  Lint 0, typecheck 0, 379 unit tests, build, 128 rendered tests, four of them
  with two or three real tabs, and Coach evaluation 30 of 30. 42 deliberate
  breaks: 41 caught at once, and one after closing a gap in a test.

### P17. Open a task that does not fit

- **Status:** done. Found by the second review of P1.
- **Why:** a task opens from its blocks in the calendar, so one that got no
  time has nothing to click. The student sees it under "What needs attention",
  but can change or delete it only through the paid Coach, or lose the whole
  week with a reset.
- **Done when:** each task named there opens in the task editor, where it can
  be changed or, if the student entered it, deleted, with no AI.
- **Result:** each task in that card has an **Edit** button, named after its
  task for a screen reader. No task is missing from both places: the local
  scheduler lists all the work it cannot place, and an AI plan keeps that list.
  A long title without spaces wraps there now, where it used to widen the whole
  page. One browser test changes one such task and deletes another, with no AI
  request; it failed first, as the button was missing. Lint 0, typecheck 0, 367
  unit tests, build, 114 rendered tests, Coach evaluation 30 of 30, and four
  deliberate breaks, all caught.

### P18. The fields of the Add task form do not overlap

- **Status:** done. Found in P1b.
- **Why:** the form had four columns at every width above a phone, and most
  often they were narrower than the inputs in them. At 1600, 1280, 821 and 700
  pixels "Task name" ran under "Earliest start", the two dates covered each
  other's calendar buttons, and "Duration (minutes)" ran past the edge of the
  card.
- **Done when:** no field covers another or leaves the card, from a phone to a
  wide screen.
- **Result:** the form has as many columns of at least 190 pixels as fit, from
  one on a phone to four, and an input is never wider than its column. A browser
  test measures every field at six widths, also with the larger text a reader
  can set, and failed at 1600 pixels before the fix. Lint 0, typecheck 0, 367
  unit tests, build, 115 rendered tests, Coach evaluation 30 of 30. Three
  deliberate breaks: two failed the test at once, and the third (columns wider
  than a phone) showed that it measured the field area instead of the card
  that cuts it off; it is caught since.

### P19. Meals make room, and a clash is named

- **Status:** done. Found while building P13, with a finding from P1e.
- **Why:** dinner was fixed at 6:30 PM, and lunch stayed at 12:15 PM when its
  hours were full, so an evening class or a day-long shift made the whole week
  "Needs a change" and closed it to AI plans. The student then read "0m of
  must-do work cannot fit before its deadline", which named neither the clash
  nor a way out. With P13 a student meets this on the first evening class they
  enter.
- **Done when:** a built-in meal never clashes with an event the student
  entered, and two events that do overlap are named where they can be changed.
- **Result:** dinner now moves between 5 and 9 PM, as lunch did between 11:30 AM
  and 2 PM, to the free half hour nearest to its usual time, also around a
  commute. A meal whose hours are full is left out, and "What needs attention"
  says which one. That card also names each clash, with the time both events
  share and an **Edit** button for each, and the status and the plan review say
  that events overlap. Leaving a meal out instead of moving it to another part
  of the day was Claude's choice. One older browser test expected the wrong
  sentence for a clash and now expects the new one. Lint 0, typecheck 0, 392
  unit tests, build, 135 rendered tests, Coach evaluation 30 of 30, and ten
  deliberate breaks, all caught.

### P20. Dialogs keep the keyboard focus

- **Status:** done. Found in T11, and done before P13, which adds a dialog.
- **Why:** the four editor dialogs left the focus on the page behind them, so a
  keyboard or screen reader user stayed in the calendar while a dialog covered
  it. Each dialog also had its own copy of the frame and its Escape key.
- **Done when:** an open dialog holds the focus, and closing it gives the focus
  back to what opened it, in both planners.
- **Result:** `app/Dialog.tsx` is the one frame for these dialogs. It is the
  browser's own modal `<dialog>`, which keeps the focus inside and returns it.
  A form that starts empty begins in its first field, and an editor at its
  heading, so a phone does not cover it with a keyboard. The dialogs look as
  before at 1280, 700 and 390 pixels: no colour in the pictures is more than 3
  of 255 steps off, in the shadow. When what opened the dialog is gone, such as
  a deleted event, the focus still goes to the top of the page. Lint 0,
  typecheck 0, 379 unit tests, build, 130 rendered tests, Coach evaluation 30
  of 30, and seven deliberate breaks, all caught.

### P21. Room in the planner's hook and page

- **Status:** done. Found when specifying P4.
- **Why:** `useWeeklyPlanner.ts` and `LoadLensApp.tsx` stood at 395 and 393
  lines, just under the limit of 400 from T6, and P4 to P11 add to both.
- **Done when:** both have room, and the page is the same as before.
- **Result:** the AI plan request and its review moved to `useAiPlan.ts`, the
  weekly page to `WeeklyPlanner.tsx`, its dialogs to `WeekDialogs.tsx`, of which
  one is open at a time, and the task for a calendar slot to `new-task.ts`. The
  hook has 284 lines now and `LoadLensApp.tsx` 92. The HTML of twelve states of
  the page, such as each dialog in an empty and in the demo week, holds the same
  lines as before; only the dialogs moved to the start of the page's section.
  Lint 0, typecheck 0, 414 unit tests, build, 135 rendered tests, Coach
  evaluation 30 of 30.

### P22. A very full week still opens

- **Status:** done. Found when specifying P4, which makes such weeks possible.
- **Why:** the Coach reads at most 250 events, tasks and planned blocks, and the
  page applied that limit whenever it described a week, also for the card that
  suggests a question. A saved week with more than that left a blank page, on
  every visit.
- **Done when:** such a week opens, and the Coach says why it cannot help.
- **Result:** only the Coach's request holds the limit now. The browser names it
  before it sends anything, and the server refuses what is larger, as before.
  A browser test opens a week with 260 more events. Lint 0, typecheck 0, 415
  unit tests, build, 136 rendered tests, Coach evaluation 30 of 30.

### P23. The task forms refuse what LoadLens cannot use

- **Status:** done. Two findings, from P1c and P1d, that P7 needs: a saved
  file must hold only what LoadLens takes back.
- **Why:** the task form and the editor accept a task of any length, and the
  form a name of any length, but the Coach refuses the whole week for one task
  of over 24 hours or one name of over 120 characters. A split whose blocks
  cannot add up, such as 150 minutes in blocks of 90 to 120, never gets any
  time, and the plan says only that there is no room for it.
- **Done when:** both forms name the problem and keep the dialog open.
- **Result:** `lib/loadlens/task-form.ts` checks a task for both forms, which
  had a copy of the rules each, and says which minimum block would add up. The
  tests hold it to the other two: at each limit the Coach takes the task, one
  step further it does not, and of eight lengths with every minimum block the
  form takes exactly those that the scheduler can plan. Lint 0, typecheck 0,
  456 unit tests, build, 145 rendered tests, Coach evaluation 30 of 30.

### P24. Work that can wait is not missing

- **Status:** done. Waiting Work in the glossary. Found in P1c, and seen in
  every picture of P14.
- **Why:** a term paper that starts or is due after this week, and has no time
  in it, made the week "Needs a change" with "5h of must-do work cannot fit
  before its deadline". That is not true, and it turned **Plan with AI** off for
  the whole week.
- **Done when:** work that can still be done after the week does not count
  against it, is still shown, and does not turn the AI plan off. Work due on
  the Monday after, with too little time left then, still counts.
- **Scope:** how a week is judged and described. The scheduler places the same
  blocks as before.
- **Result:** Unscheduled Work is missing only when it is due in the week, or so
  soon after it that half of the study hours in between cannot hold it, together
  with the other work that waits for them. All other work is Waiting Work: the
  status, the numbers and the Tradeoffs card say that it can wait until the week
  after, the Coach gets it as a fact, and the AI plans the rest. Half of the
  hours is an estimate, since a week does not know the events of the next one;
  the view of next week (P14) does. A week of 100 tasks that all wait takes 3 ms
  longer to judge. Lint 0, typecheck 0, 489 unit tests, build, 159
  rendered tests, Coach evaluation 30 of 30. All 20 deliberate breaks are caught.

### P25. The Canvas link in the database, encrypted

- **Status:** done. The owner's answer (2026-12-24) to where P3 keeps the link. A
  Daily Look in the glossary.
- **Why:** the planner can then look for new deadlines by itself, and the link
  outlives a cleared browser once sign-in exists (P12).
- **Done when:** the database holds the link only encrypted, with a key that is
  not in the database; no answer, address or log line holds it; a connected
  planner looks for changes by itself once a day; and disconnecting deletes it.
- **Design, server:** the table `canvas_links` has one row per owner. The link
  is encrypted with AES-256-GCM under a new Worker secret, `CANVAS_LINK_KEY`,
  and bound to its owner, so that a row copied to another owner opens nothing.
  `/api/canvas-feed` says on GET whether a calendar is connected and to which
  school, reads a new link and keeps it on POST, reads the kept one on a POST
  without a link, and deletes it on DELETE. A link is kept only once Canvas has
  answered with a calendar. The daily job deletes links that nobody has used for
  a year, as it does with plans. Without the setting nothing can be connected,
  and the planner offers calendar files only.
- **Design, browser:** once a day the planner reads the connected calendar when
  the student's own current week is on screen. If the calendar holds something
  that the import would tick, a card says so, and the import dialog shows it.
  Nothing enters the week without the student. What they have decided about
  calendar items moves from the browser's storage into the saved week.
- **Result:** the browser sends the link once and then never holds it. A look that
  finds something shows a card until the student opens the import or presses
  **Not now**; one that fails is made again on the next visit. A link that no
  longer leads to a calendar is reported the same way. A new `CANVAS_LINK_KEY`
  makes every kept link useless, which is the way to end them all at once. The
  route and the daily job also ran in Cloudflare's own runtime (workerd), with a
  stand-in for Canvas: a calendar of 5 MB arrives as it is read, and one of more
  than 15 MB is cut off.
- **Second reviewer:** yes, in the batch at the end of the phase.
- **Checks:** lint 0, typecheck 0, 508 unit tests, build, 173 rendered tests,
  Coach evaluation 30 of 30. All 49 deliberate breaks were caught, three of them
  only after their tests were made stricter.

### P26. Leaving loses nothing, and a page that comes back knows

- **Status:** done. Found when building P12.
- **Why:** both planners save 350 ms after the last change. A reload, a closed tab,
  a sign-in or a step from the Course Planner to the week within that time drops
  the change, although the page has said that it is saved. And with an account a
  student goes from the laptop to the phone and back. The page there still shows
  the week from before, and only the first change in it learns that a newer one is
  saved, and is lost.
- **Done when:** a change is kept however quickly the student leaves, and a page
  that comes back into view says at once that a newer week or draft is saved.
- **Checks:**
  - A change followed at once by a reload is there after it. So is one in the Course
    Planner followed at once by a step to the week and back, and one followed at once
    by a sign-in, which is in the account then.
  - A page that comes back into view after another browser has saved or reset the
    week, or ended the sign-in, shows the notice before the student changes
    anything. With nothing new it shows nothing and saves nothing.
  - A save that has failed, as without a network, is sent again when the student
    comes back to the page, or the network does.
  - No save lands with anyone but whom the page was opened for, such as one sent
    while Sign out leads away from the page.
  - A plan that is larger than what a browser lets a closing page send is saved as
    before.
- **Design:** `plannerStore` has `leave` and `comeBack`, and
  `usePlannerPersistence` calls them as the page goes out of view and comes back.
  Browsers let 64 KiB outlive a page, and the demo week takes 8. The server gives a
  mark of the owner with each load and takes a save or a reset only with that mark.
  Without it, a save sent while Sign out leads away could leave the first change of
  a new account behind in the browser.
- **Result:** the change that was lost on the way out had a finding since P1a, and
  P12's own tests lost it too. A planner that is opened again waits for the save it
  was left with. Lint 0, typecheck 0, 599 unit tests, build, 204 rendered tests,
  Coach evaluation 30 of 30. All 26 deliberate breaks are caught, one of them only
  after a test was made stricter.
- **Choice to confirm:** a page that is behind says so and offers the newer week. It
  does not load it by itself, since a half-written task or a talk with the Coach
  would be lost.
- **Second reviewer:** yes, in the batch at the end of the phase.

### P27. What the second review found in saving and accounts

- **Status:** done. From the review at the end of the phase.
- **Why:** the reviewer reproduced ten problems in what P7, P14, P25, P12 and P26
  built. Three of them can lose a student's change or keep what a student was told
  is gone.
- **Done when:** none of them can be reproduced any more, and each has a test.
- **Checks:**
  - A browser that signs in to an account with a Canvas link of its own keeps no
    link, so none is there after **Sign out** or **Delete account**.
  - A new visitor who presses **Course planner** before the week has loaded has one
    owner, and the first change is saved. A browser that keeps no cookies hears that
    nothing can be saved, and not that a newer week is.
  - A course draft whose save failed is there, and is saved, when the student opens
    the Course Planner again.
  - A copy with a study block that does not start and end on a quarter hour is
    refused.
  - Work that moves into a planned next week gets a shortest block that its new
    length can be divided into.
  - A change made just before **Sign out** is in the account.
  - Wishes typed just before a reload are there after it.
  - The Course Planner shows no draft before it has loaded, so no change is dropped.
  - A sign-in whose answer never arrives leaves the plans in the browser, as the page
    says.
  - A copy with hundreds of events at the same time opens, and can be changed and
    saved.
- **Design:** the loads of a page run one after the other, since the answer to the
  first gives a new browser its owner cookie. `plannerStore` keeps the state that did
  not reach the server until the planner opens again, and `saveAll` waits for every
  save before a form of the account goes. Google's answer leads to `/?signed-in`, and
  the server moves the plans when it draws that page, whose request shows that the
  sign-in has arrived.
- **Result:** the reviewer's scripts reproduce none of the ten any more. Lint 0,
  typecheck 0, 609 unit tests, build, 210 rendered tests, Coach evaluation 30 of 30.
  All 33 deliberate breaks are caught, four of them only after tests were made
  stricter.
- **Choice to confirm:** when the account and the browser both have a Canvas calendar,
  the account's stays and the browser's is deleted without a word, because no page
  would show a second one to disconnect. The student can connect it again.
- **Second reviewer:** no. These are the findings of one.

### P28. What the second review found in asking the AI

- **Status:** done. From the review at the end of the phase, which found twelve
  problems in the AI features. P28 to P30 take them.
- **Why:** a request that nobody waits for any more goes on, and costs up to three
  model calls. Its answer can still replace the plan after the student has turned AI
  off. Safari before 17.4 lacks two functions that the Coach and the imports use.
- **Done when:** none of these problems can be reproduced any more, and each has a
  test.
- **Checks:**
  - An AI plan request ends when the student changes the week, and the server asks the
    model nothing more.
  - Turning AI off, also in another tab, ends every request that is on its way. The
    page says so, and no answer shows up later.
  - Closing the dialog ends the request of the syllabus and of a task in the student's
    own words.
  - An answer that stops halfway is given up at the time limit.
  - The Coach, a calendar import and a syllabus work in a browser without
    `AbortSignal.any` and `Map.groupBy`.
  - The Coach offers **Retry** only where asking again can help.
  - Enter that ends a word in an input method, as for Chinese or Japanese, does not
    send the message to the Coach.
  - A task draft request with the body `null` is refused with 400.
- **Design:** `askAi` ends a request when its signal aborts and when the student turns
  AI off, and a request that ends in the browser ends the model's work on the server.
  Each feature brings its signal: the plan ends its request when another plan is shown,
  the syllabus and the task form when their dialog closes, and the Coach when the
  student presses **Stop**. The type check knows the functions of ES2023 only, so a
  newer one that an older browser lacks does not pass it.
- **Result:** the reviewer's scripts reproduce none of these problems any more. Lint 0,
  typecheck 0, 614 unit tests, build, 214 rendered tests, Coach evaluation 30 of 30.
  All 21 deliberate breaks are caught, one of them only after a test was added.
- **Second reviewer:** no. These are the findings of one.

### P29. What the second review found in the plans of an AI

- **Status:** done. From the review at the end of the phase, like P28.
- **Why:** in the middle of a week the server measures an AI plan against a plan that
  leaves out today's started work, so it can serve the wishes worse and make a day
  more than two hours busier than the student is told. The page compares with a third
  plan, which was never on screen.
- **Done when:** the server's checks, Plan Comparison and **Use the local plan** mean
  the same plan, the one that the student had, and each problem has a test.
- **Checks:**
  - Over random weeks and moments, no accepted AI plan serves the wishes worse than the
    local plan beside it, or makes the busiest day more than 120 minutes busier.
  - An AI plan that leaves every block where the calendar has it has moved nothing, and
    **Use the local plan** brings back exactly the plan that was on screen, also after a
    reload.
  - Work that begins while the AI plans stays where it is. An AI plan that comes too
    late for that is not taken, and the page says why.
  - "Takes work off Monday" is said only of a block that leaves Monday.
  - A wish that the model lists twice counts once.
- **Design:** a request for an AI plan brings along the plan that is on screen and the
  work that has started. The server uses that plan as its baseline when it keeps the
  rules and holds all of the work that is left (`lib/loadlens/plan-rules.ts`), and
  counts started work in each day's load; the prompt (v28) names those minutes. The
  Local Plan is saved beside the AI plan (`localPlan`), so the comparison and **Use the
  local plan** mean that one, also after a reload. The AI plans what begins after the
  longest wait of a request, 125 seconds, so work that begins in between stays. When an
  answer comes even later, as on a computer that slept, and other work has started by
  then, the page does not use it and says so. A block takes work off the busiest day
  only when it leaves that day, and a wish counts once however often the model lists it.
  A save with two full weeks and both plans takes up to 437 KB, so a save now has room
  for 450,000 bytes and a plan request for 120,000.
- **Result:** in a test over 120 random weeks and moments no accepted AI plan is worse
  for a wish than the plan the student had, or makes a day more than 120 minutes busier.
  The reviewer's own script, told what the page now sends, finds none in 5,291 accepted
  plans of 661 weeks. Lint 0, typecheck 0, 628 unit tests, build, 221 rendered
  tests, Coach evaluation 30 of 30. All 59 deliberate breaks are caught. Five
  gaps in the tests showed on the way and are closed, and one check turned out to be
  implied by another and is gone. The prompt was not tried with a live model.
- **Second reviewer:** no. These are the findings of one.

### P30. What the second review found in reading a syllabus

- **Status:** done. From the review at the end of the phase, like P28.
- **Why:** a syllabus without a year brings back deadlines that are over as next
  year's, with a tick, and no screen shows the year. A time in another zone counts as
  the student's own.
- **Done when:** each problem has a test, and no deadline that the text does not bear
  out starts with a tick.
- **Checks:**
  - A deadline without a year means the year that brings it closest to today. A date of
    another year shows its year.
  - "11:59 PM ET" is turned into the student's time, and the page says so.
  - What a syllabus says twice is offered once, and an exam that the planner has on its
    own day shows as a possible double.
  - Wishes and quotes in Chinese, Japanese, Korean or Thai are found in the text.
- **Design:** the code works out the year of a deadline and takes the model's word only
  where both agree. The quoted words settle it when they give a year. Otherwise it is
  one that the syllabus names, and where that leaves more than one, the one that brings
  the day closest to today (`lib/loadlens/dates-in-text.ts`). The model gives a time as
  the syllabus does, with the zone that it names and the words that name it. The code
  turns it into the student's time and looks those words up in the text. Two entries
  with the same title and day are one unless they give two times, and the one that the
  text bears out best stays. In a script without spaces between words each character
  counts as a word. A deadline that is not settled is still offered, without a tick and
  with a note that says why.
- **Result:** the reviewer's own scripts find none of the four problems any more. In
  8,500 random and hostile answers with 167,000 entries nothing was offered twice, none
  was over, and no tick was on a day more than half a year away unless the text names its
  year. An answer with 60 deadlines about the longest text takes the server 5 ms, as
  before. When all of that text is in Chinese it is 13 ms, where Workers Free allows 10,
  and 5 ms at 20,000 characters. Lint 0, typecheck 0, 638 unit tests, build, 222 rendered
  tests, Coach evaluation 30 of 30. All 67 deliberate breaks are caught. One gap in the
  tests showed on the way and is closed. A wish without any words, which would have kept
  the saved week from loading, is refused now. The prompt was not tried with a live model.
- **Known limits:** a course that runs over two years, such as "2026/27", gets no tick for
  a spring deadline without a year or weekday when it is read in the fall. A date in Thai,
  or with the name of a month that does not begin like the English one, gets no tick either.
- **Second reviewer:** no. These are the findings of one.

### P31. The verdict says which deadlines it does not count

- **Status:** done. Found in a walk through the app as a new student at the end of the
  phase.
- **Why:** after a calendar or a syllabus came in, the week read "Feasible" in green
  while its deadlines still waited for an estimate and nothing counted them. That is the
  moment when a new student looks at the verdict for the first time.
- **Done when:** the verdict on a week never covers a deadline that the plan leaves out
  without saying so.
- **Checks:**
  - With only such deadlines the verdict is **Not known yet**, and the sentence says how
    many wait for an estimate.
  - With other work that fits it is **Feasible so far**. At risk and Needs a change stay
    the first thing to say. The sentence names the deadlines in each case.
  - Next week has its own verdict. A deadline that is over, or due after the week on
    screen, is not named.
- **Design:** the state of a plan stays one of three, since the scheduler, the saved week
  and the Coach use it. `verdictOn` in `app/weekly-planner/plan-text.ts` puts the state and
  the deadlines that wait into words.
- **Result:** the walk now reads "Not known yet" after the import, and names the two
  deadlines that wait for an estimate. Lint 0, typecheck 0, 639 unit tests, build, 223
  rendered tests, Coach evaluation 30 of 30. All 19 deliberate breaks are caught.
- **Also:** the round button that closes a dialog was squeezed to an oval beside a title
  of two lines on a phone. It keeps its shape now.
- **Second reviewer:** no. It changes words on the screen.

### P32. When a week counts as "At risk"

- **Status:** done. The owner chose on 2026-12-25: only what may not fit puts a week at
  risk.
- **Why:** most ordinary weeks read "At risk" although all of their work fits and the
  reserve is untouched. In 2,000 made-up weeks with three to five classes and three to
  six must-do tasks of one to five hours, planned from Monday morning, it was 59% of the
  weeks with a Flexible rhythm, 72% with Early bird and 76% with Night owl. The only
  cause was a block outside 9 AM to 8 PM or off the chosen rhythm. The sentence beside
  the verdict did not name the block or the reason.
- **Done when:** the verdict follows the choice, the reason for each At Risk is on screen
  in words, and the hours of the chosen rhythm count as preferred ones.
- **Checks:**
  - A week is at risk when it uses the reserve or leaves out should-do work, and never for
    another reason, over 400 made-up weeks. The sentence names each reason that is true,
    with its minutes.
  - Work outside the preferred hours is a note under the sentence, with the hours of the
    chosen rhythm. A week without such work has no note.
  - The Coach does not count that note as a planning issue and does not warn of it.
  - A week that was saved under the old rule opens with the verdict of the new one, also
    before it begins.
- **Design:** the issue stays in the plan with the severity `info`, which existed and was
  unused, and `problemsOf` gives the issues that count. `PREFERRED_HOURS` takes in the
  rhythm's hours: from 8 AM for an Early bird, until 10 PM for a Night owl.
- **Found when building:** the scheduler places one task after the other and does not go
  back. With the evening as good as the day, the first tasks of the demo week took the
  evenings that the exam study needs, and a Night owl's demo week no longer fit. So a week
  that does not fit with the rhythm is planned without it as well, and the plan that leaves
  out less counts.
- **Result:** none of the 2,000 weeks is at risk any more. In 1,600 busier weeks an Early
  bird's week fits as often as before (1,485) and a Night owl's a little more often (1,508
  instead of 1,501), while the Night owl's blocks off the rhythm fall from 75% to 37%. Lint
  0, typecheck 0, 648 unit tests, build, 226 rendered tests, Coach evaluation 30 of 30. All
  22 deliberate breaks are caught, two of them only after a test got two more cases.
- **Second reviewer:** no. It changes the local scheduler and words on the screen.

## Phase 6. Polish

Branch `loop/phase-6-polish`. The findings of the earlier phases that a student notices
most come first, then what the first deployment (H14) needs, then tidying up. S8 of
phase 3 is done here too. S9 stays a gate.

### Q1. Screens that fit

- **Status:** done, on `loop/phase-6-polish`.
- **Done when:** at 390, 700 and 1,280 px no screen of either planner scrolls sideways, and the
  course grid scrolls inside its own box. The course grid names no time zone. The hour
  labels of both planners have a contrast of at least 4.5:1. The sentence of the verdict
  has room beside or under a long label. The rules of the old task form are gone.
- **Result:** the Course Planner's column takes the width of the page instead of its
  widest content, and its week needs 690 px instead of 790, so at 1,280 px it shows all
  five days. Its corner is empty. The hours beside each week, the note of the heat scale
  and the Course Planner's heatmap note use the muted colour, which has 5.4:1 on white.
  The verdict's sentence stands under a label that leaves it less than 220 px. The 118
  lines of the old task form are gone. `tests/rendered-ui-screens-fit.test.mts` checks
  all but the last. `pnpm test:rendered` now runs every `tests/rendered-*` file, so a new
  one cannot be left out of the list by mistake.

### Q2. The AI features take what the planner takes

- **Status:** done, on `loop/phase-6-polish`.
- **Done when:** a task that can start in the week may be due after it, for the task parser and the
  Coach as in the task form. The Coach takes an event at any hour of the seven days. A
  split that never gets any time comes back as a sentence that says why. A tie for the
  busiest day names every day, and a week without work names none.
- **Result:** a task has to be able to start in the week, and may be due after it, for the
  task parser and the Coach alike. An event of the Coach may take place at any hour of
  the seven days and end after them, as in the event form. When LoadLens understood a
  change and cannot make it, the Coach now answers with the task form's own sentence, or
  with one that names the week on screen, where the student used to read "could not
  validate that response" after a paid request. The busiest day is a list: every day that
  ties for it, and none when nothing but meals is planned. The Course Planner's card and
  the two cards beside the titles say it the same way, since Monday and Wednesday tie in
  the sample draft. A model's time without an offset is one on the student's clock, and a
  day that its month does not have is refused (`modelTime` in
  `lib/loadlens/planner-items.ts`). The Coach's prompt is `loadlens-coach-v10`.

### Q3. Say that a block was not done

- **Status:** done, on `loop/phase-6-polish`.
- **Done when:** a student can say of a work block whose time has started that it was not done, and
  can take that back. Its minutes then go back into the plan from now on, and the
  numbers, a reload and the next week follow. Without a word from the student, started
  work counts as done as before. An event on top of a block in progress is named.
- **Result:** a started block opens the task's editor with a line that LoadLens counts it as
  done, and **I did not do it** takes the block out of the plan. A replan then finds its
  minutes among what is left of the task, so the numbers, a reload and the next week follow
  without a new field in what is saved (`withBlockEnding` in `lib/loadlens/replan.ts`). A
  notice at the bottom of the window offers Undo until the next change. It brings back the
  plan from before, also an AI plan, unless other work has started since. An event on top of a
  block in progress is named under "What needs attention", and one press ends the work at the
  last quarter hour before it. Blocks that are over have a check mark in the calendar, so the
  student sees what LoadLens counts as done.

### Q4. Take an import back

- **Status:** done, on `loop/phase-6-polish`.
- **Done when:** one press after a calendar import or a syllabus takes back everything that it added
  or changed, and nothing else.
- **Result:** a calendar import and a syllabus end with the notice of Q3. It says how much came
  in and what moved, such as "LoadLens added 3 events and 1 deadline, and moved 1 deadline."
  Undo brings back the events, the tasks, the deadlines that wait for an estimate, what was
  decided about Canvas, and the plan from before, also an AI plan. An import of deadlines alone
  is in no plan, so taking it back leaves the plan alone, also one that has come since. Undo
  lasts until the next change, so it never brings back what the student has removed.

### Q5. Words about saving are true

- **Status:** done, on `loop/phase-6-polish`.
- **Done when:** nothing on a page says that work was saved while saving is off or failing. A saved
  plan that this version cannot read stays in the database, and the page treats it as a
  load that failed.
- **Result:** the card of the plan review speaks of choosing ("Go with this schedule?", "Choose
  this schedule", "✓ Chosen"), since LoadLens saves every change by itself. The Coach no longer
  says that it saved a change, and the Course Planner's note and the text about saving beside
  **Save a copy** follow the status (`savesChanges` in `lib/loadlens/persistence.ts`). A browser
  test lists every sentence about saving while a save fails and after a failed load. A saved plan
  of another version, or one that is no plan, stays in the database: the page says that it did
  not load and saves nothing, and a reset is the way out.

### Q6. The week by keyboard

- **Status:** done, on `loop/phase-6-polish`.
- **Done when:** each week grid is one tab stop, arrow keys move between days and half hours, and
  Enter does what a click does. The focus goes to a useful place when what held it
  vanishes. Every button of a page has a name of its own.
- **Result:** each week grid is one stop of the Tab key (`app/WeekWindow.tsx`), so the demo week has
  21 stops where it had 313, and the Course Planner 30 where it had 221. The arrow keys go
  through a day and to the same time of the next one, and scroll to what they reach. Half
  hours under a class or a task are no buttons any more, and everything in a grid is at least
  24 pixels wide and high. When a press removes what held the focus, `app/useFocusKeeper.ts`
  moves it to the closest part that is still there: the item now at that time, the card of a
  row, the messages of the Coach, or the title. A block says its day, and each button of both
  planners has a name of its own. The outline of the focus has a contrast of 3.6 to 1 with
  white, where it had 1.6. No screen reader has been tried.

### Q7. Fewer hours where a student does not want them

- **Status:** done, on `loop/phase-6-polish`.
- **Done when:** must-do work that is due after the week uses the reserve only when next week cannot
  hold it. A free preferred hour wins against one outside. On the made-up weeks of P32
  no week that fits today stops fitting, and the blocks outside the preferred hours are
  counted before and after.
- **Result:** a free preferred hour before the deadline now goes before every hour outside, on
  any day (`placeTask` in `lib/loadlens/scheduler.ts`). A week that does not fit that way is
  planned again without the preferred hours, without the work rhythm and without both, and the
  plan with the most room counts. On 1,800 made-up weeks, 600 for each rhythm, 420 blocks are
  outside the preferred hours where 1,471 were, and 190 weeks have one where 666 had. 1,672
  weeks fit where 1,668 did, and none stopped fitting. The busiest day has 4 minutes more on
  average. Must-do work that can wait for next week leaves the reserve alone: in 900 full
  weeks with most deadlines after the week, the plans use 4 hours of it where they used 24.

### Q8. Next week follows this week

- **Status:** done, on `loop/phase-6-polish`.
- **Done when:** a class or shift that comes into this week also reaches a next week that is planned
  already. The card about a new week stays until the student closes it, also after a
  reload.
- **Result:** `withNewRepeats` in `lib/loadlens/new-week.ts` copies a class or shift that comes
  into this week, by hand, from a calendar or from the Coach, into a next week that is planned
  already, and plans that week again. It adds nothing that next week holds, by its id, its
  calendar id, or its title and times. An event that turns into a class counts as one that
  comes in. A notice at the bottom of the window says so. Its Undo takes the class out of next
  week again, and after an import out of both weeks. The Coach's Undo covers both weeks too, and
  brings an AI plan of next week back. The titles of what came along into a new week are saved
  with it (`handover` in the snapshot and in a Planner Copy) until the student closes the card.
  The card also goes when its week is over.

### Q9. Planning takes less time

- **Status:** done, on `loop/phase-6-polish`.
- **Done when:** the plans of the generated weeks stay the same to the minute, `planAt` for a full
  week takes at most two thirds of its time today, and a schedule request computes its
  free slots once.
- **Result:** a week with twelve tasks, classes, shifts and meals is planned in 1.1 ms where it
  took 6.1, one that does not fit in 2.0 ms (8.4), and the local part of a schedule request takes
  1.7 ms (12.5), all measured here on Node once warm. The plans of 400 generated weeks in six
  time zones are the same to the byte, as are their routines and what a schedule request sends.
  Three things cost the time. `lib/loadlens/zoned-time.ts` asks `Intl` for a zone's offset at the
  start of each UTC day and once more for an instant only when the offset changes that day. All
  420 zones that Node knows were checked for 1975 to 2037: none changes twice within a day.
  `buildSlots` reads the times of the events once and not for each quarter hour. That was over
  half of the time, and no finding had named it. A schedule request divides its week once. A
  server also drops the zones and days it remembers once that is a lot, since a request can name
  any: before, each spelling of a zone's name kept a formatter of its own for good.

### Q10. Wrong AI settings say so

- **Status:** done, on `loop/phase-6-polish`.
- **Done when:** a setting that LoadLens cannot use is named in the log, by name and without its
  value, and a wrong fallback does not turn the primary off. The two providers are
  checked in the same way. A broken fallback is reported as such.
- **Result:** with the first request after a start, the server's log names each AI setting that
  LoadLens cannot use and what follows from it, such as "AI_FALLBACK_PROVIDER names no provider,
  so there is no fallback", and never the value. That covers the names of the providers, the
  keys, the models, the efforts and the four limits. One module, `lib/server/ai-provider.ts`,
  reads the settings of both providers, and the gateway, the AI Notice and the report ask it. So
  the Coach's model is no longer chosen apart from the others, and both are checked alike.
  A wrong fallback leaves the first provider as it is. A model name that cannot be one turns off
  only what would use it, and those requests are not counted. The default model does not step in,
  because it could cost many times what the owner meant to pay. When a fallback fails too, the
  log has a line of its own with its provider and status. OpenRouter's overload and time limits
  (408, 503 and 504) and Claude's 504 now go on to the fallback, also when OpenRouter reports
  them in an answer with the status 200, which passed for an invalid answer before. An upload
  that breaks off gets a 400 from every route. One finding stays as it is: the Claude SDK has no
  option to leave out `ANTHROPIC_CUSTOM_HEADERS`. They go to the Claude API only, and the adapter
  says so.

### Q11. Tidy up

- **Status:** done, on `loop/phase-6-polish`.
- **Done when:** nothing in `lib/` serves only the tests, no component is over 400 lines, a test run
  prints no usage lines, and the documents of the challenge entry say what they are.
- **Result:** nothing in `lib/` is there for the tests alone any more. The mock adapters, the
  replies of the Coach's old preview, `validateClaudeSchedule`, `buildClaudePlanningContext` and
  the scheduler's counter of its runs are gone, and the tests use what the routes use. No
  component is over 400 lines. The Coach drawer, which had 531, is a frame of 146 lines in
  `app/LoadLensCoach.tsx`. Its messages, proposal card, composer and waiting line are in
  `app/coach/`, and `useCoachConversation.ts` there holds what a student can do in it. Its markup,
  focus and scroll position were the same before and after at 33 steps, in both planners. A test
  run prints no usage lines, where it printed 140. The pages in `docs/submission/`, the demo
  handoff and the implementation plan say on top that they are records, and the handoff describes
  Plan with AI. In a heatmap a screen reader finds a row for each day, with the day as its name.
  Two findings needed no change: later tests already reload a changed event, an AI plan and a wish,
  and `generatedAt` keeps its name, because saved weeks hold it. Its comment says what it is.

### Q12. What the closing checks found

- **Status:** done, on `loop/phase-6-polish`.
- **Done when:** a student's work is not replaced or deleted without fair warning, also while it
  does not load or cannot be saved. No AI setting brings a key into a request or the log. The
  fullest week that the planner can hold is saved. A test fails for each deliberate break of phase
  6.
- **Result:** the card that offers the plan of this browser shows only while the account's own is on
  screen. After a failed load, or when another browser has saved since, nothing can take the place
  of that one. A student who signs in or out with changes that could not be saved is asked first,
  and the question names the planner to save a copy of. The account's card says that nothing is
  saved, too. **Reset course draft** asks as the week's reset does. A model name must have the form
  of its provider's models, so a key in its place is reported without its value and goes nowhere.
  A save may have 600 KB. `tests/fullest-week.test.ts` builds the fullest two weeks (502 KB in
  Chinese), with a type that makes a new field of a snapshot an error until it is part of them. The
  five breaks that no test had noticed are caught now. A request that a page gives up when it loads
  again is no failure of the server in the browser tests any more. That had failed one run in 40.

## Phase 7. First deployment

Branch `loop/phase-7-first-deployment`. LoadLens goes online on the owner's Cloudflare
account (H14), after what the public address needs first.

### L1. Ready for a public address

- **Status:** done, on `loop/phase-7-first-deployment`.
- **Done when:** Cloudflare's logs hold no address of a visitor. Every answer carries the usual
  security headers, also a file that Cloudflare serves without the worker. The starter template's
  image service, which no page uses and which answered with a 500 in the packaged worker, is out.
  The app has one public address.
- **Result:** `wrangler.jsonc` turns off the invocation logs, which hold the headers of every
  request with the visitor's IP address, and the preview addresses. `withSecurityHeaders`
  (`lib/server/security-headers.ts`) puts five headers on each answer of the worker, and
  `public/_headers` puts the same five on the built files. No other site can show LoadLens in a
  frame. `/_vinext/image` now leads to vinext's own answer, a redirect to a file of LoadLens.

## Phase 8. What the live test found

Branch `loop/phase-8-live-findings`. The AI test on the live site (H14) showed three places where
LoadLens knows more than it says. None of the three changes what a model is told to do, so no paid
evaluation is needed.

### R1. The Coach knows each day

- **Status:** done, on `loop/phase-8-live-findings`.
- **Why:** asked "How busy is my Thursday, and what is the most urgent thing this week?", the Coach
  answered that it has no figure for Thursday and cannot say what is urgent. It may quote only
  LoadLens's own facts, and those name the busiest day and the sums of the week. The planner's own
  card suggests "Where is my breathing room smallest?", which has no answer either.
- **Done when:** the facts about a week have each of its days by name, and from today on in a week
  under way: what is planned, how much of it is events and how much is work, and how much more work
  the day has room for. They count as the busiest day does. One more fact names the next deadline.
  The facts about courses have each day by name instead of a row of five numbers. The system prompt
  and the AI Notice stay as they are.
- **Result:** to "How busy is my Thursday?" the Coach can now quote "6h 30m planned: 4h 30m of events
  and commutes, 2h of work. 6h 30m still free for work." The free time is what the week's hours for
  work still hold beside events, meals and planned work, so it includes the reserve. In a week under
  way the first day is called "Wednesday, from now on", and the days before it are left out. The next
  deadline is that of work that is left, and a tie names all of it. A fact that is a sentence stands
  under its name in the Coach's drawer, where the old layout left no room for the name.

### R2. The Coach writes as the planner does

- **Status:** done, on `loop/phase-8-live-findings`.
- **Why:** the card of a change showed a deadline as `2026-09-19T18:00:00-05:00`, the times of a
  weekly commitment as `Monday 540-615`, every field of a task of which only the name changes, and
  effects such as `feasible → feasible`. A fact under an answer read "Weekly breathing room minutes
  312".
- **Done when:** the Coach shows every date, time, length, priority, place, type, status and issue in
  the planner's words, in the week's time zone. The card of a changed item lists the fields that
  change. Of the effects it shows the verdict and those that change. The forms and the Coach take
  their words from one list. The model reads the facts as before.
- **Result:** the card of a longer, earlier errand reads "Deadline: Sat, Sep 19, 6:00 PM" and
  "Duration: 1h 30m" on one side, "Sat, Sep 19, 2:00 PM", "2h 30m" and "Everything else: Stays as it
  is" on the other, and "Weekly feasibility: Feasible, as before" below. It is less than half as long
  as before, so on a phone the change fits above the buttons. When the model proposes what the item
  already is, the Coach asks what to change instead of showing an empty card. The course card names
  the days whose load changes, where it had a row of five numbers. `lib/loadlens/coach-words.ts`
  holds the Coach's words, and `lib/loadlens/labels.ts` those that it shares with the forms.

### R3. A wish that cannot be met says so

- **Status:** done, on `loop/phase-8-live-findings`.
- **Why:** with "Keep Friday free, and no work after 8 PM" the demo week has no other place for 2
  hours. The page said "1 of your 2 wishes is met" and "2h against it", as if the AI had missed
  them.
- **Done when:** LoadLens looks for a plan of the same work that comes nearer to the wishes than the
  AI plan. When it finds none, the page says so above the calendar, and beside the wishes with what
  can make room. When it finds one, it says nothing of the kind. The same holds for the rest of a
  week under way.
- **Result:** of the plan that the live site made, the page now says "1 of your 2 wishes is met, and
  LoadLens finds no plan that comes closer." My first design planned the week without the hours that
  a wish rules out and counted what was left over. I tried it on 1,000 made-up student weeks. A far
  longer search found a nearer plan for 59 of the 334 plans that it called the nearest. Now the task
  with the least room goes first, and each block also tries every other start: 8 of 281. It runs in
  the browser. In Node it took about 7 ms for a plan, and 74 ms at most. 24 deliberate breaks of it
  each fail a test.

## Phase 9. A Coach that answers more

Branch `loop/phase-9-coach-answers`. The owner chose this phase on December 26. A model is told new
things in it, so it ends with a paid test of at most 2 dollars.

### A1. The Coach says when something takes place

- **Status:** done (2026-12-27)
- **Why:** to "When do I study for the exam?" the Coach can name a day but no time, because an answer
  may quote only facts, and no item of the calendar is one. What it is told is no help either: the
  times of classes are in the student's zone, and those of meals, commutes and planned work in UTC,
  where Tuesday evening is Wednesday. An answer that names "Homework 3" fails, because of its digit.
- **Done when:** an answer can point at items of the calendar, and LoadLens writes below it when each
  one takes place: all planned work of a task, what of it has no time, and its deadline, each time of
  an event, and the weekly times of a course or a commitment. For each day that is still ahead, one
  more fact lists what the day holds, with times. The model only says what to show. A number of its
  own, or a day that nothing below its sentence shows, does not reach the student, and the times
  do. The names of the student's items may have numbers. Every time that goes to the model is on the
  student's clock, with the date of each weekday. The Coach evaluation asks such questions in both
  planners and checks the times that are shown.
- **Result:** `lib/loadlens/coach-answer.ts` writes the rows below an answer. For the demo week the
  question above gets the three study times, each on a line of its own, and the deadline. Events with
  one name share a row, and a list of a day has its events and its work in order, without meals. The
  sentence is checked for numbers and days, "today" and "tomorrow" too. One that says more than the
  rows gives way to "Here is what your week shows.", and the server's log says so. Such an answer
  failed as a whole before. The prompt is version 11, and the context of the demo week has 18,800
  characters where it had 16,200, about 0.2 cents more for each message. The Coach evaluation has 9
  new cases, which check the lines that are shown. The AI Notice already names what is sent. 34
  deliberate breaks each fail a test. What the real model makes of it is for A5.

### A2. A deadline in the student's own words reaches the form

- **Status:** done (2026-12-27)
- **Why:** "Study for the exam for three hours before Thursday morning" gives a draft without a
  deadline, because a morning is no time. The form then asks for the day too, which the student has
  said. Found in G10 and again on the live site.
- **Done when:** the model reports the day that the student names, and the clock time or the part of
  the day only when they say one. LoadLens makes the deadline of it. When the student gave no hour,
  the form says which one LoadLens has put there, and why. A deadline that the words do not name
  stays empty. The live check has cases for the usual ways to say it.
- **Result:** the model reports a deadline as a day, a clock time or a part of the day where the
  student says one, and whether the work has to be done before that begins or may go on in it.
  `lib/loadlens/task-deadline.ts` makes the deadline of it: "before Thursday morning" is Thursday at
  8 AM, "by Thursday" is 11:59 PM, and "for Thursday's exam" is Wednesday at 11:59 PM, as the reader
  of a syllabus takes it too. The form then says "You gave no hour, so LoadLens put in the start of
  that morning. Check it." until the student changes the deadline. An hour that is over, or that
  leaves no time after the earliest start, stays empty, so the form asks for it. The model gets the
  dates of the next seven days, in which each weekday is the one that the student means. That is
  within what the AI Notice says. The live check has seven ways to name a deadline, or none, with
  the deadline that LoadLens should make of each. The real model reads them in A5.

### A3. The Coach knows every deadline

- **Status:** done (2026-12-27)
- **Why:** an assignment from Canvas waits for the student's estimate, and the Coach does not hear of
  it. So it can call the week feasible while the planner says **Feasible so far**, and name a later
  deadline as the next one. An empty week is feasible for the Coach too, where the planner says "Not
  known yet". Found in P31 and R2.
- **Done when:** the Coach's facts and items hold the deadlines that wait for an estimate, and the
  verdict that the planner shows. The facts list every deadline that is still ahead, in order. The AI
  Notice covers what is sent.
- **Result:** the page sends the deadlines that wait for an estimate too. Two facts list what is due,
  one until the end of the week and one after it, so that "What is due this week?" does not get a
  whole term, and an entry says when it waits for an estimate. `lib/loadlens/verdict.ts` decides the
  verdict for the planner, the Coach's fact and the card of a change. A week that holds nothing of
  the student's own but a changed meal is **Not known yet** now, as every week without work is. No
  change can target such a deadline: the Coach says where the student enters the estimate. The
  context of the demo week grows by 450 characters with its one such deadline, and by about 260 for
  each more. The limit of a request is 120,000 bytes, since a term of deadlines brings the largest
  one to 93 KB. The Coach evaluation has 4 new cases. The AI Notice already names what is sent. 37
  deliberate breaks each fail a test.

### A4. The Coach says when the student is free

- **Status:** done (2026-12-27)
- **Why:** "When am I free on Friday?" has the answer "12h still free for work", without the hours.
- **Done when:** a fact for each day still ahead has its free times, which add up to the free time
  that the day's other fact names.
- **Result:** "When am I free on Friday?" gets each free time on a line of its own, such as "5:00 PM
  to 6:30 PM", and a full day says "No time left". These are the times within the hours for work that
  hold neither an event, a meal nor planned work, and the day's other fact now adds up the same ones.
  In a week under way today begins with the next free quarter hour. The context of the demo week
  grows by 800 characters. The Coach evaluation has 2 new cases. 13 deliberate breaks each fail a
  test.

### A5. The new instructions pass with the real model

- **Status:** done (2026-12-27)
- **Why:** a model is told new things in A1 to A4, and only the real one shows what it makes of them.
- **Done when:** the new cases of A1 to A4 and a part of the old ones pass with `claude-opus-5-5`,
  and `docs/evals/` has the results.
- **Result:** the owner approved up to 2 dollars for two rounds on their Mac, where the key is. The
  first sent what was new and led to A6, and the second sent everything after A6 and A7. All 12 task
  drafts and all 56 Coach cases passed, for 1.28 dollars in all
  ([results](evals/live-check-2026-12-27.md)). LoadLens had to replace no sentence. One of them was
  wrong all the same, about which day holds the most work, and A8 corrects that.
  `scripts/live-check.ts` makes only the checks and sends only the Coach cases that it is asked for
  (`--checks`, `--coach`), and refuses a name that it does not know. Its report has what Claude wrote,
  as it came, since LoadLens may replace a sentence or refuse an answer.

### A6. A chat pays for its week once

- **Status:** done (2026-12-27)
- **Why:** each question to the Coach sends the whole week again. In the first paid round of A5 a
  question cost 4.3 cents, 3.6 of them for the week, which this phase has made a quarter longer.
  Claude can keep the beginning of a request for five minutes and read it again for a twentieth of
  the price, but the question stands before the week, and a week under way says the time to the
  minute.
- **Done when:** the week or course draft comes first, letter for letter the same until the plan
  changes or a quarter of an hour passes, with a marker for Claude's cache. What changes with each
  question follows it, with the time. OpenRouter gets the same data in one text. What is sent stays
  the same, and so does the AI Notice. The live check shows that the week comes from the cache, and
  that the real model still knows what "today" and "tomorrow" mean.
- **Result:** Claude gets the week first, with the marker, and then the time, the question and the
  chat. A first question pays about 4.5 cents for the demo week instead of 3.6, since Claude takes a
  quarter more to keep it, and one within the next five minutes about 0.2. So it pays off once one
  question in five follows another. The Coach evaluation has 7 new cases, some of them at a fixed
  time in a week under way, such as "What is left for today?", and so has the live check. A dry run
  of the live check answers each case now, so it finds a broken case for free. An AI plan stays as
  it is: to keep its data would cost each plan 2.8 cents more and save 10 cents for each repair, and
  no plan of the live checks has needed one. 16 deliberate breaks each fail a test. In the second
  round of A5 a question whose week was in the cache cost half a cent instead of 4.3.

### A7. What the second review of the Coach found

- **Status:** done (2026-12-27)
- **Why:** the review of A1 to A6 found the cache and the checks right, and these gaps beside them:
  - On a Sunday "tomorrow" is in the next week, and the Coach could answer with the Monday that is
    over. A day that is over has no facts, and an answer that names one fails.
  - "Move Groceries to tomorrow" passes with hours that the student never gave. "To Thursday" asks.
  - An answer may name 20 facts and 40 items, and a week has more of both.
  - The Coach gets the deadlines of a whole term since A3, and the AI Notice speaks of the week.
  - The task form's route reads a deadline in a time zone that it does not know, and fails.
  - Seven mistakes in A6 and in the days of a sentence would have failed no test.
  - Six tests about the demo week would have failed from January 1, 2027 on, when its dates show
    their year. My own check with the clock of the next year found them.
- **Done when:** each of these has a test that fails without its fix, and all tests pass by the clock
  of another year too. The Coach evaluation asks about tomorrow on a Sunday, about a day that is
  over and one that comes back next week, and for a move to tomorrow.
- **Result:** the names of the facts about a day have its date, such as "What is on Thu, Dec 24", so
  the model and the student see which week it is in. The instructions, version 13, say what to do
  with a day of another week. A move to "today", "tonight" or "tomorrow" asks for its hours, and one
  that names two days asks without a day. The AI Notice has one more sentence for the Coach, "It
  also sends the names and dates of your deadlines after that week.", which the owner approved on
  December 27, 2026. The live check sends the week as the page does. The Coach evaluation has 4 new
  cases. 22 deliberate breaks each fail a test.

### A8. The Coach knows which day holds the most work

- **Status:** done (2026-12-27)
- **Why:** in the second paid round of A5, to "Is my flexible work balanced across the week?" Claude
  wrote that Tuesday carries the heaviest day. Tuesday is the busiest day with its events, and
  Wednesday holds the most work. The fact said "4h" without a day, and an example in the instructions
  took the busiest day for the one with the most work.
- **Done when:** the fact names the day, or each day that ties for it, by the same measure as the
  planner's summary, also in a week under way. The example says no more than its fact. The Coach
  evaluation asks for the day with the most work.
- **Result:** the row now says "Most flexible work on one day: 4h on Wednesday". The name of the busiest
  day's fact tells the model that it counts events and work together. The instructions are version 14.
  The Coach evaluation has a new case, 57 in all. 11 deliberate breaks each fail a test. The real
  model has not seen this yet: both approved rounds were over, and the next live check has the case.

## Phase 10. A sturdier live site

Branch `loop/phase-10-sturdier-site`. The owner chose this phase on December 27: "First visits need
far less computing time, only LoadLens's own scripts may run, and a merge can go online without a
sign-in code." It sends nothing to a paid model.

**What the phase starts from.** The page is one screen, and nothing of it depends on who asks for it
but the account and the AI providers. For that the worker carries React's server parts and vinext,
draws the page anew for each visit, and takes 50 ms of computing time for the first one. A free
worker has 10. vinext writes the page's data into inline scripts, so no rule can say which scripts
may run. And 48 of the 106 known holes that `pnpm audit` finds came with Next.js and vinext.

### W1. The page asks for what only the server knows

- **Status:** done (2026-12-27)
- **Done when:** the page is the same for everybody. It asks `GET /api/opening` who is signed in and
  which AI providers there are, at the same time as it asks for the saved week, and shows the week
  when both are there. A sign-in brings along what the browser had saved before the page opens, on
  the server's own way back from Google. When the answer does not come, the week still opens, and
  no AI gets anything that the student has not agreed to.
- **Result:** `GET /api/opening` answers with the account and the AI providers, and sets no cookie, so
  a new browser stays one owner. Google sends a student back to `/api/account/arrived`, which brings
  their plans along and leads to the page. What an action could not do stays in the address, where
  the page reads it. Both planners wait for the answer, ten seconds at most. Without it they say
  nothing of accounts, and the server refuses an AI request of a student who has not agreed. 12
  deliberate breaks each fail a test.

### W2. The first page is a file

- **Status:** done (2026-12-27)
- **Done when:** the build writes the page with its opening screen into a file, and Cloudflare serves
  it without the worker. The worker answers `/api/` and nothing else, and holds no part of React,
  Next.js or vinext. An address that is not there gets a small page that says so. Cloudflare's own
  router shows both in a test. The screens look as before. The computing time of a first visit is
  measured before and after.
- **Result:** plain Vite builds LoadLens, with React's plugin and Cloudflare's, in place of vinext and
  Next.js ([ADR 0009](adr/0009-serve-the-page-as-a-file.md) has the reasons). The page took a fresh
  worker about 50 ms and takes none now. The worker is 1.8 MB instead of 3.7 MB, the browser loads
  137 KB of code instead of 165 KB, and a build takes 3 seconds. 92 packages are gone, with 48 of the
  106 known holes. 15 pictures of the screens are the same to the pixel. When an answer fails in a way
  that nobody foresaw, the log says where, without the message, which could hold a student's words.
  16 deliberate breaks each fail a test. The public demo on ChatGPT Sites was not tried with this.

### W3. Only LoadLens's own scripts may run

- **Status:** done (2026-12-27)
- **Done when:** the Content-Security-Policy names what the page may load, run and talk to, which is
  LoadLens itself, and Google for the sign-in form. A script that gets into the page does not run,
  and neither does one from another site. Every browser test runs under the rule and fails when
  the page breaks it.
- **Result:** the policy in `lib/server/security-headers.ts` allows nothing but LoadLens's own files and
  answers, and Google for the form that signs a student in. In Chromium an inline script, a script of
  another site, an `onload` and a link that is a script do not run, and the page can send nothing to
  another site by a request, a picture, a form, a frame or a style. The page needed no change for it:
  a PDF, a saved copy and the sign-in work as before. What the policy stops is an error in every
  browser test. 10 deliberate breaks each fail a test.

### W4. No known hole in what LoadLens is made of

- **Status:** done (2026-12-27)
- **Done when:** `pnpm audit` names no serious or critical hole, or the backlog says why one cannot
  reach anybody. GitHub looks once a week whether what is online has a new one, and tells the
  owner. The tools are as new as they can be without a new way of working.
- **Result:** `pnpm audit` found 106 known holes in what is online and in its tools, 49 of them serious or
  critical. One is left, a moderate one in esbuild 0.18, which `drizzle-kit` brings along. It lets
  other sites read what esbuild's own development server gives out, and `drizzle-kit` never starts
  that server. Every package was resolved anew: React 19.3.1, Vite 8.4.6, Wrangler 4.176.1 with
  Cloudflare's plugin 1.72.4, and the Claude SDK 1.25.0, whose newer types asked for one more check in
  `claude-adapter.ts`. The worker runs with Cloudflare's rules of December 17, 2026. Wrangler needs Node.js
  22.19. `.github/workflows/weekly-audit.yml` looks once a week. ESLint, TypeScript and Playwright
  stay for now (see the findings).

### W5. A new version never leaves a page without its files

- **Status:** done (2026-12-27)
- **Why:** 50 seconds after the third deployment the page came without its styles, because it was
  new and its files were not everywhere yet. And a page that has been open since before a deployment
  no longer finds the file that reads a PDF.
- **Done when:** one command puts a version online: first the new files beside the old ones, then the
  page. Files that a page may still ask for stay for a month. When the new version does not answer
  as it should, the one before comes back by itself, and the command fails.
- **Result:** `pnpm release` does it (`scripts/put-online.ts`), and takes about three minutes, because it
  waits after each step until every answer has been right for a minute. The test looks at a
  stand-in for Cloudflare with three places, one of which gets a version 45 seconds late, and asks
  at every moment each place for the files of every other place's page. Three rehearsals ran with the
  real Wrangler against a local stand-in for Cloudflare's API: from a site without a list, with a new
  page, and with a worker that fails. When a token has too few rights, Wrangler writes the
  owner's mail address and the name of the account, so the command passes on the reason alone. The
  next version still goes online in one step, because the site has no list of its files yet.

### W6. A merge goes online by itself

- **Status:** done (2026-12-27). The first real run failed (W10), and the second put this phase online.
- **Done when:** GitHub puts each new version of `main` online with the command of W5, once all of its
  checks have passed, and applies the migrations before. Only `main` can use the token, and no log
  shows the address of the site. Without the token, as in somebody's copy of the repository, the
  step says so and passes. What the owner sets in Cloudflare's dashboard stays.
- **Result:** the job `release` in `.github/workflows/ci.yml` runs `pnpm release` for each push to `main`
  once both other jobs have passed. The three secrets lie in GitHub's environment `production`,
  which the owner has set up. A newer push no longer stops a run on `main`, which could be in
  the middle of putting its version online. `keep_vars` in `wrangler.jsonc` keeps the owner's own
  settings.

### W7. The limits forget, and can turn the AI off

- **Status:** done (2026-12-27). The owner chose to delete the counts every night.
- **Why:** the tables that count AI requests keep every row, with the network address of everybody who
  has used the AI. Only the current day counts. And an owner who sets the daily limit to 0 to stop
  the AI gets the default of 50.
- **Done when:** the daily job deletes the counts of earlier days, and a daily limit of 0 for the whole
  app turns the AI off, as the page then says.
- **Result:** the daily job deletes the rows of earlier days from the four tables, at most 2,000 of
  each a night. A limit of 0 turns the AI off, whichever of the four it is, since each of them alone
  then allows nobody a request. Nothing is asked, counted or sent, a student who presses an AI
  button reads that the AI is turned off for everybody, and the server's log names the setting.

### W8. The first answer of a fresh worker takes half the time

- **Status:** done (2026-12-27)
- **Why:** found in W2. The first answer of a fresh worker with a saved week takes about 11 ms, where
  Workers Free has 10. Half of that goes to the first look at `process.env`, for which Cloudflare's
  runtime loads its own copy of a module of Node. The same settings lie in the `env` that comes with
  each request, where they cost nothing.
- **Done when:** the server reads its settings from there. The first answers of a fresh worker are
  measured before and after, and a test fails when server code asks `process` again.
- **Result:** server code gets its settings from `loadLensSettings` (`db/runtime-env.ts`). Measured in
  Cloudflare's own runtime on this computer, with five fresh workers each: the first answer to a page
  that opens takes 4.4 ms in place of 8.2, and the one with the saved week 6.8 in place of 10.6. Of
  that, the tool that measures takes 3.2 and 5.4, so about a quarter of LoadLens's own share is left.
  A test lets the worker use `process` nowhere while a page opens. The first AI request of a fresh
  worker still pays for it, because the Claude SDK looks there for settings of its own.

### W9. What the second review found

- **Status:** done (2026-12-27)
- **Why:** W1 to W8 change what everybody loads and who may put it online, so two reviewers read them
  before the pull request. They found eleven weak spots, and none of them was online.
- **Done when:** each of them has a test that fails without its correction, or is named as a limit.
- **Result:**
  - When the page that is online did not come, a release put an empty one there and passed. It now
    stops before it changes anything.
  - The first step of a release now looks for the new files too, so a build that lacks one reaches
    nobody. A version that stays at its first step no longer loses the files of its page a month
    later.
  - The version from before comes back also when somebody presses Ctrl+C or cancels the job, and
    Cloudflare gets that order for two minutes instead of once. Four rehearsals with the real
    Wrangler tried it against the stand-in for Cloudflare. A stopped release was back after a second.
  - On GitHub the build no longer sees the token, and a run of an older version leaves the newer one
    online. A token that was stored with a line break stays out of the log. The tests find a file
    whose name would stop the next release.
  - Signing out takes back the consent to the AI in the browser at once. A page that could not learn
    who uses it names no consent, so the next student's week goes to no AI under the one of the
    student before.
  - A limit that Cloudflare's dashboard stores as a number no longer stops the AI.
  - One limit stays. When the last step of a release fails, some visitors get the new page without
    its files for a minute.

### W10. A refused release says why

- **Status:** done (2026-12-27)
- **Why:** the first release from GitHub failed. Cloudflare let the token read, and refused each
  change. The site kept the version from before, but the log said that the new one "is still
  online", and it lacked Cloudflare's own reason, which came without a code. The script also gave
  the order to bring the version from before back ten times, although that had never gone.
- **Done when:** the log has the reason in Cloudflare's words, with nothing private in it, and says at
  once that the version from before is online.
- **Result:** of an answer of Cloudflare the log now has every word, but no address of the site, no
  account and no email address. Of any other error of Wrangler it has the first line, because one of
  them lists the accounts. When Cloudflare does not take the order to bring a version back, the
  script looks which one is online before it asks again. Three tests failed before the correction.

## Phase 11. Closer to a student's real week

Branch `loop/phase-11-real-week`. The owner chose this phase on December 27: "You can count work that
was half done, LoadLens notices a cancelled class, and the Coach takes your estimate for a deadline. I
ask you before any paid AI test."

**What the phase starts from.** A real week goes otherwise than planned, and LoadLens can hear only part
of that. Started work counts as done, and a student can say of a block only that they did none of it. A
new week counts what the old one had planned as done, and takes no correction. A class that is cancelled
once can only be deleted, and then every week after it lacks the class too, because each week copies its
classes from the one before. An import says nothing of what a calendar no longer has. And a student who
tells the Coach how long something takes is sent to a form.

### E1. Say how much of a block was done

- **Status:** done (2026-12-27)
- **Done when:** in the editor of a started block a student can choose by the quarter hour how much of it
  they did. The rest goes back into the plan from now on, and Undo brings the plan from before back.
  To say that they did none of it stays one press.
- **Result:** `app/weekly-planner/DoneChoice.tsx` holds both answers: the button **I did not do it**, and
  "I did only … of it" with the quarter hours of the block, which shows the button that plans the others
  again. While the work goes on, the choice ends with the quarter hour that is running. A block of 15
  minutes has only the first button. The rest is `endBlockAt`, which already ended the work in time for
  an event (Q3).

### E2. Bring back what a new week counts as done

- **Status:** done (2026-12-27). **Second reviewer:** E9, it changes what is saved.
- **Done when:** the card of a new week names each task that is still due and has planned time that
  counts as done, with how long that was. A student can say that they did none of it, or how much, and
  the rest comes into the new week, until they take that back. It is so after a reload and in a Planner
  Copy as well. A week from before this opens as it did.
- **Result:** the hand-over holds that work itself (`doneWork`), as tasks with the minutes that count as
  done. The ended week is gone once the new one is saved, so nothing else could bring it back. The titles
  in `done` stay, because the page of the version before reads them. Also a task that goes on is named
  now, since a part of it counts as done, and a student who was away for two weeks finds the work of
  both. A row goes once its task is due. When the student expects a task to take less by now than was
  planned of it, no more than that comes back.

### E3. A class that is cancelled once comes back

- **Status:** done (2026-12-27). **Second reviewer:** E9, it changes what is saved.
- **Done when:** a student can say of a class or a work shift that it does not take place this week. It
  leaves the week's plan, the planner lists it until the week is over, and one press puts it back. The
  week after has it at its usual time, whether that week is planned already or not. **Delete event** still
  takes a class out for good, now also out of a next week that is planned already.
- **Result:** the editor of a class or shift says that LoadLens plans it every week until it is deleted,
  and has the button **Canceled this week** ("next week" while that is on screen). A week keeps what is
  cancelled in a list of its own, `cancelled`, beside its events, so nothing that plans or shows a week had
  to learn of it. Whatever asks what the week holds beyond its plan reads both lists: the week after, an
  import, new ids, the setup guide and a Planner Copy. A class that the student has cancelled, and that its
  calendar then moves, takes place at the new time. `withNewRepeats` became `withSameRepeats`, which also
  takes a deleted class out of a planned next week, and its Undo brings it back there. The student sees
  "canceled", as American English has it, and the code and the documents keep the spelling that they had.

### E4. A calendar says what it no longer has

- **Status:** done (2026-12-27). **Second reviewer:** E9, it changes what is saved.
- **Done when:** an import names what the week has from this calendar and the calendar has no longer:
  classes and other events that are still ahead, and deadlines. What the student ticks leaves the week.
  A class that the calendar has again in a later week comes back next week, as in E3. Nothing is named
  that came from another calendar, or that the calendar may only not reach. The daily look at Canvas
  tells of it too, until the student has decided. Undo brings everything back.
- **Result:** the import has a section "No longer in your calendar", whose rows start with a tick, and the
  card of the daily look says "No longer there: …". `lib/loadlens/calendar-gone.ts` compares the week with
  the calendar. An entry can be missing for other reasons, so it says nothing where it cannot be sure. A
  series tells by its rule what it has. For everything else an item now remembers the calendar it came from,
  by a hash of that calendar's name, and the calendar must reach past it. What a student imported before
  this has no such mark, so of that only a series tells. What they keep although it is gone comes without a
  tick the next time. A calendar is now read for a year ahead, so that an exam that moves into the next
  month counts as moved, and a series for five weeks, as before: 340 series without an end took 1.3 s for
  a year. The fullest week that can be saved has grown from 502 to 588 KB, with the work of E2 as well.

### E5. The Coach takes an estimate for a deadline

- **Status:** done (2026-12-27). **Second reviewer:** E9, it changes the gateway and what is saved.
- **Done when:** to "The lab report takes me three hours" the Coach proposes the task that the waiting
  deadline becomes, with the week's numbers before and after. When the student confirms it, the deadline
  waits no longer, and Undo lets it wait again. A number comes only from the student: the Coach asks how
  long something takes and never says so itself. The page of the version before works as it did.
- **Result:** the Coach proposes the task that the planner's own form would make (`estimate.ts`), with what
  else the student said of the work, such as one piece on campus. Apply takes the deadline off the list,
  Undo puts it back, and "it" means it all the while. The number has to be the student's:
  `coach-estimate.ts` looks for a length in their words and asks for one when there is none, even when the
  model proposes a number. Another name or deadline stays with the calendar, and the Coach says so. A
  length that no task can have, such as 40 hours, was an error for every task. It now gets the words of the
  task form. The request brings the sources of the deadlines along, of which the model gets nothing, so the
  fullest one has 139 KB and may have 160 instead of 120. The instructions are v15, and the evaluation has
  5 more cases, 62 in all.

### E6. The Coach changes an estimate that the student has given

- **Status:** done (2026-12-27). **Second reviewer:** E9, it changes the gateway.
- **Why:** a task whose deadline comes from a calendar or a syllabus is read-only for the Coach, all of it.
  After E5 a student could give an estimate in the chat and not correct it there.
- **Done when:** the Coach can change what the student has decided about such a task: how long it takes, how
  important it is, how it may be split, where and from when on. Its name and its deadline stay as the
  calendar has them, and the Coach says so. Nor can the Coach delete it.
- **Result:** every task can be changed in the chat now, also those of the demo's Canvas. When a change is
  about the name, the deadline or a deletion of one from outside, the answer says where it comes from and
  that the planner can do it (`changesWhatIsImported`). For a new day the Coach asks such a task only from
  when on, no longer for a deadline that it could not take. The name of such a task now means the task and
  not one of its blocks. The model reads another `editable` than before, but the fingerprint keeps the old
  one, or an open page of the version before would refuse every change. A test holds that fingerprint
  against the one that is online today. The instructions are v16, and the evaluation has 4 more cases, 66
  in all.

### E7. The Coach understands that a week went otherwise

- **Status:** done (2026-12-27). **Second reviewer:** E9, it changes the gateway and what is saved.
- **Done when:** to "My lab on Thursday is cancelled" the Coach proposes what E3 does, and to "I dropped the
  lab" to delete it for good. To "I only did half of the essay yesterday" it says where a student enters
  that.
- **Result:** the model has a fourth operation, `cancel`, and the card says what comes of it: "Canceled this
  time, back the week after", or "Deleted for good". A class from a calendar can be cancelled in the chat as
  well, since that is the student's to say, but not changed or deleted there. What happens only once has no
  week after to come back in, so cancelling it deletes it. The Coach knows what is cancelled already, says
  so when asked, and sends the student to the planner's list to put it back. After **Apply** the chat says
  what was done, where it said "was updated" of everything. The page now sends the names and times of what
  is cancelled, which the notice's words cover. An older page sends none and works as before. The
  instructions are v17, and the evaluation has 10 more cases, 76 in all.

### E8. The new instructions pass with the real model

- **Status:** done (2026-12-27). The owner had approved up to 2 dollars.
- **Done when:** the Coach's questions of G10 and A5 and the new ones of E5 to E7 pass with the real model,
  among them the one that A8 corrected, and somebody has read every sentence against the week.
- **Result:** two rounds took 1.47 dollars ([results](evals/live-check-2026-12-28.md)). In the first all 82
  cases passed. Two of its 29 answers said something wrong all the same, and one refusal sent the student to
  the wrong place, which E15 corrects. In the second all 54 cases passed, and every reply is right. The
  question that A8 corrected got the right day in both.
- **Limits:** Claude words each answer anew, so a round that passes does not rule out a wrong sentence later.

### E9. What the second review found

- **Status:** done (2026-12-27)
- **Done when:** a second reviewer has read E2 to E7, and each weak spot has a test that fails without its
  correction, or is named as a limit.
- **Result:** 18 weak spots, 10 in what is saved and 8 in the Coach. 17 of them are corrected in E10, E11
  and E12, each with a test. The last one is a limit, which E12 names.

### E10. A calendar takes nothing away that it still has

- **Status:** done (2026-12-27). **Second reviewer:** it changes what is saved.
- **Why:** seven spots of E4. A calendar that says "No longer there" with a tick takes a task with its
  estimate along at one press, so it has to be sure.
- **Done when:**
  - a deadline that Canvas moves for one section, which gives it another UID, has moved and is not gone;
  - a second calendar with the same name that shares one invitation says nothing of the first;
  - a file that covers only some days says nothing of the others;
  - a class whose one date moves to a later week takes place in the weeks between;
  - a class that is dropped after its Monday does not come back each Monday;
  - a class that the student has moved is known to its calendar in the next week too;
  - what the student keeps although it is gone stays kept in the weeks after.
- **Result:** the import asks first what is still there, and only then what is gone. An assignment is known
  by the number in Canvas's link, whatever UID its entry has. A file must still hold half of what the week
  has from it, and speaks only of the days that it covers. A deadline that a new entry may stand for comes
  without a tick, with a note. When one date of a class moves to another week, the week after has the class
  at its usual time. A class without a date ahead leaves with its dates of this week that are over. 9,600
  readings of unchanged calendars, over six weeks each and with random changes by the student, called
  nothing gone that the calendar still had, except for one of the two when the week had a class twice. The
  largest calendar file takes 1.3 s instead of about 1, and one whose entries all have the title of a class
  2.5 s instead of about 20. A deadline that came in under a section's own UID before this is offered as new
  when it moves.

### E11. A new week and Undo lose no work

- **Status:** done (2026-12-27). **Second reviewer:** it changes what is saved.
- **Why:** three spots of E1, E2 and E3.
- **Done when:** the Undo of an import still knows what was done of a task, the question of E2 about work
  that was done is there after one more week, and to delete one of two equal classes leaves the planned
  next week as it is.
- **Result:** when an import takes out a task that has begun, its Undo puts the work back that was done of
  it, so nothing is planned twice. A card of E2 that the student has not closed passes its work on to the
  next week's card, where it joins what counts as done of the same task since. It asks for at most 100 tasks,
  so that a saved week has room for them. A class leaves a planned next week only when no class of this week
  stands for it any more, and one that is an exam there by now stays. The reviewer's random weeks found no
  lost work and no other difference in 11,146 checks. A release that is taken back is a limit: the version
  before this phase knows nothing of canceled classes, so those are missing until the student adds them.

### E12. The Coach takes only what the student said

- **Status:** done (2026-12-27). **Second reviewer:** it changes the gateway.
- **Why:** eight spots of E5, E6 and E7.
- **Done when:** a corrected estimate gets the splitting that suits it, the number in a proposal is one that
  the student named as a length, a new task or class cannot stand in for the deadline that waits or the
  class that is cancelled, and what the Coach says of a cancelled class is what the change does.
- **Result:** `said-length.ts` reads the lengths in a message, such as "an hour and a half", "2-3h" or "an
  hour longer", and the number of the model has to be one of them, up to a quarter hour. Otherwise the Coach
  asks for the hours, now also when it changes a task that is there. A clock time, a count or the number in
  a name is no length. A new task with the name and the day of a deadline that waits counts as its estimate.
  A new event in place of a cancelled class is refused, with the way to put the class back. What cannot be
  cancelled for one week is deleted, and LoadLens says so in a sentence of its own. In the Course Planner
  nothing can be cancelled for one week. "It" goes on meaning the class that was cancelled, also when
  another one has its name. The instructions are v18, and the evaluation has 2 more cases, 78 in all.
- **Limits:** lengths are read in English only. To "3 horas" the Coach asks once more, and "3" is enough. It
  also asks again after "a few hours", and after "Lab report 2 hours" for a task named "Lab report 2". A
  length that the student said of other work counts when the model gives the same number. A page of this
  phase gets no answer of the Coach from a worker of the phase before, which happens only when a release is
  taken back, and until the student reloads. A week with 100 tasks and 100 deadlines, all with Chinese names
  of 120 characters, is too long for the Coach.

### E13. A calendar that is read again, and one that only looks alike

- **Status:** done (2026-12-27). **Second reviewer:** it changes what is saved.
- **Why:** a second look at E10 and E11 found seven more spots, six of which those corrections brought.
- **Done when:**
  - of two deadlines with one name, each follows its own entry when the teacher moves both;
  - after the release, a deadline for a section that came in before it is known by what the student decided;
  - a class that is put off by a week is there once in every week after;
  - a file of one week cancels a class for that week alone, and takes no class out for good;
  - of two calendars with one name, the second has no tick on what is not in it when it shares one entry of two;
  - a class that was dropped does not come back when the student takes the same file again;
  - a class that moves to a later week and back takes place at its usual time.
- **Result:** a deadline with an entry of its own stands for no other of its name. What LoadLens kept under a
  section's own UID is found by the assignment that the entry is for, and so is what the student decided
  about it. A class that is put off onto a time at which it takes place anyway is only cancelled this week,
  and so is one whose calendar does not tell of the week after. When a file and the week share one entry of
  two, nothing has a tick and the row says why. A file from Outlook has an id of its own, which settles it.
  The last dates of a class, all of them over, start without a tick. `isCalledOff` marks a class that its
  calendar has called off, so that it is news once the calendar has it again, and it comes back with the
  student's own name, kind and place. In 2,100 made-up weeks with six deadlines, no change by the teacher
  left a wrong date or lost an estimate. In 360 made-up terms no class was missing, double or there by
  mistake. Before this, that went wrong in 24 of them.
- **Limits:** when a teacher deletes one of two deadlines with the same name and makes it anew, LoadLens cannot
  tell which one it was. The old one stays without a tick, beside the new one. A class that the student has
  renamed leaves for good when its calendar has no entry of it at all, as no name leads to the later dates.

### E14. The Coach understands an ordinary answer

- **Status:** done (2026-12-27). **Second reviewer:** it changes the gateway.
- **Why:** the second look at E12 found six more spots, five of which it brought.
- **Done when:** "3, in one piece" and "3, thanks" answer the question how long, a name is never found inside
  another word, "an hour more" is never the whole length, a day's deadline that the student names again
  counts as its estimate whatever time they say, and a class that is cancelled this time can be given up.
- **Result:** in the answer to the question how long, a number counts whatever the student says after it, as
  long as it is not what the number counts, such as "3 exams". Lengths of parts are added up, also in "3
  chapters, 2 hours each". "An hour more" counts from the length so far, once, and never as the whole length.
  After an answer without a length the Coach asks again and says what one looks like. A name is found only as
  words of its own, and what LoadLens itself says in the chat (`CHAT_SENTENCES`) names nothing. A new task for
  a waiting deadline keeps the calendar's deadline, whatever hour the student named. For a class that is
  cancelled this time, the Coach says how to give it up: put it back, then delete it. The instructions are v19,
  and the evaluation has 4 more cases, 82 in all. Of 104,000 made-up answers none was asked again. The longest
  message is read in less than a millisecond.
- **Limits:** "half" and "an hour a day until Friday" are asked again. A name that is an ordinary word, such as
  "Reading", can still be taken for the work when the student means the word. The Coach does not know a name
  that the student shortens, such as "lab report 3" for "Lab report 3: Enzymes". When it takes less than two
  hours to do work that the student wants in one piece, they have to say so again with a longer estimate.

### E15. The Coach says only what stands below it

- **Status:** done (2026-12-27)
- **Why:** in the first round of E8 every case passed, and every number, day and change was right. But two of
  the 29 answers said something wrong. "Your TA office hours are canceled, so that afternoon is open": LoadLens
  had planned work into a part of it. "Two sessions on your portfolio around dinner": they were at 9 AM and at
  7 PM. And a student who had dropped a class of their calendar was sent to that calendar, although the planner
  can delete it.
- **Done when:**
  - a sentence calls a time free only above what that day holds, whatever the model writes;
  - the Coach names each part of the day that has some of the work, and says where a student deletes what
    their calendar brought;
  - the evaluation has a case for each of these, and they pass with the real model.
- **Result:** `coach-answer.ts` gives way to a plain sentence when a time is called free above rows that do not
  tell of it, as it does for a number or a day. The instructions are v20. A case of the evaluation can name
  words that have to be in a message or would be wrong there. It has 3 more cases, 85 in all.
- **Limits:** no code knows whether a sentence is true in every other way, such as the part of the day that it
  names. The rows below it are right.

## Findings not yet scheduled

- **Nobody compares the length of a new task with what the student wrote.** The Coach may take a wrong number
  for work that is not in the planner yet. The student sees it on the card before they confirm it. The check
  of E12 could read it there too, but the form for a new task asks for several numbers at once. Found in
  E12.
- **A calendar that has a class twice at one time brings it into the week twice.** Canvas has one entry for
  each section, and a student can be in two of them. LoadLens could take two entries with one title and one
  time for one event, as it does when the student has typed the class in. Found in E13.
- **A Canvas class that a student has renamed can leave for good.** Canvas gives each date of a class an id
  of its own, so LoadLens finds the later ones by the title that the calendar has for the other dates of this
  week. A class with one date a week has no other. When that is cancelled, the week after lacks the class,
  and the next import offers it as something new. Found in E4.
- **A file of Google Calendar could tell of more.** It holds the whole calendar, but LoadLens takes each file
  to cover only the time from its first entry to its last. So it says nothing when what is gone was the last
  one. The `PRODID` line and the calendar's name tell such a file from an invitation. Found in E10.
- **A date that moves into a planned next week does not get there.** The current week keeps it, and the next one
  opens as the student planned it. They find it when they read their calendar with that week on screen. Found
  in E10.
- **A class date that has moved once is copied into the weeks after it.** It is a class, so LoadLens repeats
  it. An import of the calendar then offers to take the copies out. A student who imports no more deletes one
  of them. Found in E10.
- **A page whose opening failed does not ask again.** Until the student reloads it, it says nothing of
  accounts and gets no answer of an AI. When that happens right after a sign-out, the other tabs go
  on showing the week of the student who has left. Found in W9.
- **A new version could be tried before anybody gets it.** Cloudflare lets a version wait at 0 % of the
  visitors and answers from it when a request asks for it by a header. A release could look there
  first. Found in W9.
- **The page asks for the Canvas connection in a request of its own.** `GET /api/canvas-feed` could
  come with the opening, which saves one request to the worker for each visit. Found in W9.
- **ESLint 9 gets no more corrections since August 6, 2026.** ESLint 10 does not work with
  `eslint-plugin-react`, so the change needs another plugin for React's rules, such as
  `@eslint-react/eslint-plugin`, and a look at which rule takes the place of which. TypeScript 7 waits
  for `typescript-eslint`, which takes versions below 6.1. Neither runs on the site. Found in W4.
- **On a Sunday the Coach cannot say what tomorrow holds.** It reads the week on screen, and asks
  the student to switch to the next one. The page could send the next week's Monday along, or
  switch by itself. Found in A7.
- **LoadLens can know a better start and not use it.** When one block of an AI plan has a free start
  that is nearer to the wishes, LoadLens could move it, or tell the student. It now only leaves out
  that it finds no nearer plan. Found in R3.
- **Claude Opus 5.6 is out, at the price of Opus 5.5.** Opus 5.5 stays until September 22, 2027 at
  least. The newer model can end an answer with the stop reason `schema_enforcement_failed`,
  which `claude-adapter.ts` takes for an unfinished answer, and it needs an account that lets
  Anthropic keep the data for 30 days. The owner chose Opus 5.5 before the newer one was there,
  so the change is theirs to choose, and G10's check would run again. Found in G10.
- **After a reset that failed, the page says "Storage unavailable" for too long.** The label and
  the sentences about saving stay until the next change, although everything is stored. Found in
  the review for Q12.
- **The Weekly Planner's hook is 512 lines.** `app/weekly-planner/useWeeklyPlanner.ts` holds the
  whole state of the week. The 400 lines of Q11 are for components, but it is the next file to
  split. Found in Q11.
- **Both heatmaps have their own `heatColor`.** The two functions do the same and could be one.
  Found in Q11.
- **The fallback does not step in for a provider that is down.** OpenRouter's 502 and Claude's
  500 stay with the first provider, because the AI Notice says that data goes to the second one
  when the first "is too busy". Stepping in there too needs other words in the notice, which are
  the owner's to approve, and every student is then asked again. Found in Q10.
- **A class that moves in this week stays as it was in a planned next week.** LoadLens cannot
  tell a corrected time from a class that moves once, so each week keeps its own, and the student
  has to change both. A notice could offer the same change for next week. Found in Q8.
- **A class that the student renamed can be offered again after a week.** Some calendars
  give each date of a class an ID of its own. A new week copies the class with last week's
  ID, so the import knows the copy by its title and time only. Found in P14.
- **A calendar does not notice the study time for its exam.** A syllabus turns an exam into
  work that ends the evening before. The note on possible doubles compares the work of one
  day, so an exam that a calendar brings in later comes without it. Found in P30.
- **Google asks for its own logo and font on the sign-in button.** The button keeps
  to Google's colours, sizes and words, but has the older flat logo and the page's
  font. The files to use are in the download on Google's
  [branding page](https://developers.google.com/identity/branding-guidelines), which
  the development container cannot reach. The owner can put the logo in the place of
  `public/google-g.svg`. Found in P12.
- **There is no privacy page.** Google shows LoadLens's name and logo on its page
  only after it has verified the brand, which takes a home page and a privacy policy
  on a domain of one's own. What LoadLens stores and sends is in the AI Notice, the
  account's card and the README. The words of a policy are the owner's to approve.
  Found in P12.
- **A page that is behind asks for a click each time.** A student who goes from the
  phone back to the laptop sees the notice and presses **Load the newer week**. The
  page could load it by itself when nothing on it would be lost, such as a
  half-written task, a talk with the Coach or an Undo, and it cannot tell that yet.
  Found in P26.
- **An AI plan request says the same thing several times.** For the demo week the
  planning context is 46 KB. A third of it is the starts that fit the work rhythm,
  which for a Flexible rhythm are all of them, and a quarter is what blocks of the
  same task and length repeat of each other. Naming only the starts that do *not*
  fit, and one list for equal blocks, would make a plan cheaper and faster. The
  prompt changes with it, so it belongs into the live run (S9). Found in P9.
- **A shift that ends between 2 and 3 AM on a Sunday grows by an hour each
  spring.** In the night when clocks spring forward, a 2 AM end becomes 3 AM,
  as that hour does not exist, and the weeks after copy the 3 AM. The saved
  event cannot tell this from a shift that always ends at 3, so the fix is a
  repeating event that keeps its local times. Found by the second review of
  P1.
- **A changed commute can end up with another trip of its day.** LoadLens numbers
  the trips to campus of a day, and a change belongs to a number. Once the first
  class of the day is deleted, cancelled or moved, what the student changed about
  its commute shows for the second. Found in E3.
- **A deleted meal or commute stays deleted.** The Coach can delete one, and
  once its Undo is gone, only Reset brings it back. Since P1c it stays away in
  every new week too. Found in P1c.
- **A saved week keeps its time zone.** A student who moves, or first opened
  LoadLens while travelling, stays in the old zone from week to week, and only
  Reset changes it. Found in P1c.
- **Much of the text is very small on a phone.** At 390 pixels, 581 pieces of
  text in the Weekly Planner are under 12 pixels: block details at 8, hour
  labels at 9, kickers and the save status at 11. WCAG sets no minimum, so
  this is a readability call for the owner. Found in T11.
- **An IPv6 network can still use up the whole day's AI budget.** H19 caps
  each address at 20 a day, but IPv6 counts by /64, and one /56 or /48 holds
  hundreds or thousands of /64 networks; tunnel brokers give out /48s for
  free. Such a holder, or anyone with three IPv4 addresses, can still spend
  the day's 50 requests within minutes, and AI then stops for everyone until
  midnight UTC. The budget also counts route requests, not provider calls.
  Options: count IPv6 by /48 for the daily cap as well (it would group
  unrelated phone users whose carrier hands out /64s from one /48, much as
  IPv4 carrier NAT does), or Cloudflare Turnstile on AI requests, the option
  the owner did not pick for H19. Found in the second review of H17; the /48
  part stayed open in the second review of H19.
- **Plain http on a custom domain keeps the plain cookie name.** There
  another site under the parent domain can still plant it, http and https
  give one browser two owners, and a planted duplicate never clears. Use the
  plain name only on localhost and redirect other http to https. Found in
  the second review of H18.
- **A proxy in front of the dev server can trip the origin check.** A tunnel
  or preview proxy that ends TLS may send an https Origin to an http URL, so
  every AI call gets 403. An optional `ALLOWED_ORIGINS` setting would fix it.
  Found in the second review of H9.
- **The build copies `.env.local` into `dist/server/.dev.vars`.** The
  Cloudflare Vite plugin does this for local previews. `dist/` is ignored by
  git and `wrangler deploy` does not upload the file, but a host that uploads
  the whole `dist/` folder would receive the keys. Check in H14. Found in H12.
- **The schedule call is not streamed.** It works within the current
  timeouts. Revisit with the live latency numbers from G10 and the time
  budget in H2.
- **The default OpenRouter referer is the address of the old public demo.** It
  is hard-coded in `lib/server/structured-provider.ts` and should follow the
  deployment when the app moves in H14.
- **After a refusal fallback the usage line counts one model only.** The
  top-level token counts cover the model that answered. The declined
  attempt's tokens are in `usage.iterations` and are not added in. Revisit if
  the live numbers in G10 show fallbacks happening.
- **A brief provider error fails the request at once.** With SDK retries off
  and no fallback configured, one 500 or a dropped connection means the
  student has to ask again. One quick retry inside the time budget would hide
  most of these. Decide it with the live error rates.
- **Two time-budget tests check less than the running app.** One reads the
  components' source to see that each AI request uses the shared waiting
  time, and one runs the attempt loop on a fake clock. T9's browser flows
  should cover the waiting time for real.
- **A schedule request costs several times a Coach message, but both count
  as one AI request.** Found in H7. If the daily allowance turns out to be
  too loose or too tight, count a schedule request as more than one.
