// Live check of the AI routes against the real Claude API. IT SPENDS MONEY.
// Run it only with the owner's approval and a budget they set:
//
//   pnpm build
//   node --env-file=.env.local --experimental-strip-types \
//     scripts/live-check.ts --budget-usd=4 --out=live-check-report.json
//
// It sends some tasks in a student's words, one syllabus, two AI plans, one of them
// with wishes, and the Coach evaluation through the built worker, with the shipped defaults.
// It starts no request that could take the total past the budget, so with less
// than about 3.5 dollars it leaves out the AI plans. Every week and syllabus that
// it sends is made up, and no key goes into its report.
//
//   --dry-run         answers the provider's part locally and spends nothing.
//   --checks=NAME,…   makes only these checks, by their names in the report.
//   --coach=ID,…      sends only these cases of the Coach evaluation.

import { AsyncLocalStorage } from "node:async_hooks";
import { writeFile } from "node:fs/promises";
import { mock } from "node:test";
import { type CoachEvaluationCase, coachEvaluationCases } from "../evaluations/coach/v1/cases.ts";
import {
  evaluateCoachCase,
  summarizeCoachEvaluation,
  type CoachEvaluationResult,
} from "../evaluations/coach/v1/harness.ts";
import { evaluationConsent } from "../evaluations/consent.ts";
import type { AiRouteName } from "../lib/loadlens/ai-time-budgets.ts";
import { createDemoScenario } from "../lib/loadlens/fixtures.ts";
import { restOfWeek } from "../lib/loadlens/replan.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import { currentWeek, schedulingInputOf } from "../lib/loadlens/starting-week.ts";
import type { Plan } from "../lib/loadlens/types.ts";
import { weighWishes } from "../lib/loadlens/wishes.ts";
import { addDays, localDate, toZonedIso } from "../lib/loadlens/zoned-time.ts";
import type { AiUsageRecord } from "../lib/server/ai-usage-log.ts";
import { asCoachEnvelope } from "../tests/helpers/coach-envelope.ts";
import { createFakeD1 } from "../tests/helpers/fake-d1.ts";
import { validSchedule, wishEntry } from "../tests/helpers/schedule-reply.ts";

type Json = Record<string, unknown>;

function argument(name: string) {
  const prefix = `--${name}=`;
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length);
}

const dryRun = process.argv.includes("--dry-run");
const budgetUsd = Number(argument("budget-usd"));
if (!Number.isFinite(budgetUsd) || budgetUsd <= 0) {
  throw new Error("Give the owner's budget, for example --budget-usd=4");
}
const outputPath = argument("out");

/** The ones that an option names, as in `--coach=ID,…`, and without the option all of them. */
function chosen(option: string, all: readonly string[]) {
  const names = argument(option)?.split(",") ?? all;
  const unknown = names.filter((name) => !all.includes(name));
  if (unknown.length > 0) throw new Error(`--${option} names ${unknown.join(", ")}, which is none of ${all.join(", ")}`);
  return names;
}

const wantedCases = chosen("coach", coachEvaluationCases.map(({ id }) => id));
const coachCases = coachEvaluationCases.filter(({ id }) => wantedCases.includes(id));

// The check is of the shipped defaults, so settings that would change the
// provider, the model or the effort are taken out of this process.
for (const name of [
  "AI_FALLBACK_PROVIDER",
  "ANTHROPIC_MODEL",
  "ANTHROPIC_EFFORT",
  "ANTHROPIC_COACH_MODEL",
  "ANTHROPIC_COACH_EFFORT",
  "ANTHROPIC_CUSTOM_HEADERS",
]) {
  delete process.env[name];
}
process.env.AI_PROVIDER = "claude";
// The budget limits this check, and not the limits for students.
for (const name of [
  "AI_REQUESTS_PER_MINUTE_PER_ADDRESS",
  "AI_DAILY_REQUESTS_PER_OWNER",
  "AI_DAILY_REQUESTS_PER_ADDRESS",
  "AI_DAILY_REQUESTS_TOTAL",
]) {
  process.env[name] = "1000";
}
if (dryRun) process.env.ANTHROPIC_API_KEY = "sk-ant-dry-run";
const apiKey = process.env.ANTHROPIC_API_KEY?.trim() ?? "";
if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set in this process");

/** Removes the key from anything that is about to be shown or saved. */
function redact(text: string) {
  return text.split(apiKey).join("[key]");
}

// US dollars per million tokens. An answer that another model gave, which
// happens after a refusal, is counted at the higher rate.
const RATES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
};
const OTHER_MODEL_RATE = { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 };

// The most that one request to a route could cost: its longest prompt, and the
// longest answer of each attempt with the larger one after a cut-off.
const WORST_CASE_USD: Record<AiRouteName, number> = { taskDraft: 0.15, coach: 0.3, syllabus: 1, schedule: 3 };

// --- what the server writes to its log --------------------------------------

const usage: AiUsageRecord[] = [];
const warnings: string[] = [];
const originalLog = console.log;
console.log = (...values: unknown[]) => {
  const [first] = values;
  if (typeof first === "string" && first.startsWith("{") && first.includes('"ai_call"')) {
    usage.push(JSON.parse(first) as AiUsageRecord);
  }
};
console.warn = (...values: unknown[]) => {
  const text = values.map((value) => (typeof value === "string" ? value : JSON.stringify(value))).join(" ");
  if (warnings.length < 40) warnings.push(redact(text).slice(0, 400));
};

function costUsd(record: AiUsageRecord) {
  const rate = RATES[record.servedModel ?? record.model] ?? OTHER_MODEL_RATE;
  return (
    (record.inputTokens ?? 0) * rate.input +
    (record.outputTokens ?? 0) * rate.output +
    (record.cachedInputTokens ?? 0) * rate.cacheRead +
    (record.cacheWriteInputTokens ?? 0) * rate.cacheWrite
  ) / 1_000_000;
}

function sum(values: number[]) {
  return values.reduce((total, value) => total + value, 0);
}

let reservedUsd = 0;
const running = new Set<Promise<void>>();

/**
 * Runs `work` only when its worst case still fits into the budget. Work that runs
 * holds its own worst case until it ends, and most of it costs far less, so this
 * waits for it before it gives up.
 */
async function withinBudget<T>(route: AiRouteName, work: () => Promise<T>): Promise<T | "skipped"> {
  const worstCase = WORST_CASE_USD[route];
  while (sum(usage.map(costUsd)) + reservedUsd + worstCase > budgetUsd) {
    if (running.size === 0) return "skipped";
    await Promise.race(running);
  }
  let end = () => {};
  const ended = new Promise<void>((resolve) => { end = resolve; });
  running.add(ended);
  reservedUsd += worstCase;
  try {
    return await work();
  } finally {
    reservedUsd -= worstCase;
    running.delete(ended);
    end();
  }
}

// --- the built worker, reached without a network port -------------------------

const LOCAL_ORIGIN = "http://loadlens.local";
const database = createFakeD1();

type Worker = { fetch(request: Request, env: unknown, context: unknown): Promise<Response> };

function callWorker(request: Request) {
  // Cloudflare names the address of a visitor, by which the server counts.
  request.headers.set("cf-connecting-ip", "192.0.2.1");
  return worker.fetch(request, { ...process.env, DB: database }, { waitUntil() {}, passThroughOnException() {} });
}

/** What a dry run answers in place of Claude during a piece of work. */
const dryRunAnswer = new AsyncLocalStorage<unknown>();

function dryRunResponse() {
  return Response.json({
    id: "msg_dry_run",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: [{ type: "text", text: JSON.stringify(dryRunAnswer.getStore() ?? "Dry run.") }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 1_000, output_tokens: 200 },
  }, { headers: { "request-id": "req_dry_run" } });
}

/** Where the texts of Claude's answers go during a piece of work. */
const heard = new AsyncLocalStorage<string[]>();

/**
 * Does the work, and adds what Claude wrote during it, as it came: LoadLens may replace
 * a part of an answer or refuse it. It is about made-up weeks and tasks only.
 */
async function hearing<T extends object>(work: () => Promise<T>): Promise<T & { said: string[] }> {
  const said: string[] = [];
  return { ...await heard.run(said, work), said };
}

async function keepWhatClaudeSaid(response: Response) {
  const said = heard.getStore();
  if (!said) return;
  const { content = [] } = (await response.clone().json().catch(() => ({}))) as { content?: Array<{ text?: string }> };
  for (const { text: words } of content) if (words) said.push(words);
}

// `fetch` is replaced before the worker is loaded, because the server code
// keeps the `fetch` that it finds then. A dry run must never reach the network.
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url.startsWith(LOCAL_ORIGIN)) return callWorker(new Request(input, init));
  const response = dryRun ? dryRunResponse() : await realFetch(input, init);
  await keepWhatClaudeSaid(response);
  return response;
};

/**
 * Does the work at a time of its own, if it has one, by the clock that the server reads too. That
 * clock stands still for the whole script meanwhile, so nothing else may run.
 */
async function atTime<T>(now: string | undefined, work: () => Promise<T>) {
  if (!now) return work();
  mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
  try {
    return await work();
  } finally {
    mock.timers.reset();
  }
}

const workerUrl = new URL("../dist/server/index.js", import.meta.url);
const { default: worker } = (await import(workerUrl.href)) as { default: Worker };

async function post(path: string, body: unknown) {
  const startedAt = Date.now();
  const response = await callWorker(
    new Request(`${LOCAL_ORIGIN}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...evaluationConsent() },
      body: JSON.stringify(body),
    }),
  );
  const answer = (await response.json()) as Json;
  return { status: response.status, code: answer.code ?? null, latencyMs: Date.now() - startedAt, answer };
}

// --- the checks -----------------------------------------------------------------

const scenario = createDemoScenario();
const { timezone } = scenario.settings;
const input = {
  fixedEvents: scenario.fixedEvents,
  tasks: scenario.tasks,
  availability: scenario.availability,
  settings: scenario.settings,
};

/** A deadline as a model reports it, with null where the student says nothing. */
function reported(date: string, said: { time?: string; partOfDay?: string; doneBy: "start" | "end" }) {
  return { date, time: null, partOfDay: null, ...said };
}

/** The morning of a Wednesday. The demo week has fixed dates, and so no today. */
const WEDNESDAY = "2026-12-23T10:07:00-06:00";

/**
 * Usual ways to name a deadline: what the student writes, the deadline on their clock that
 * LoadLens should make of it, how a dry run reads it, and when they write it, if not in the demo week.
 */
const TASKS_IN_WORDS: Array<[words: string, deadline: string | null, read: object | null, now?: string]> = [
  [
    "Study for the database exam for three hours before Thursday morning",
    "2026-09-17T08:00",
    reported("2026-09-17", { partOfDay: "morning", doneBy: "start" }),
  ],
  [
    "Study for Thursday's exam for 3 hours. This is a must-do task and I can split it into 60-minute blocks.",
    "2026-09-16T23:59",
    reported("2026-09-17", { doneBy: "start" }),
  ],
  ["Read chapter 4 for an hour, due Wednesday", "2026-09-16T23:59", reported("2026-09-16", { doneBy: "end" })],
  [
    "Two hours on the lab report, it has to be done by Friday at noon",
    "2026-09-18T12:00",
    reported("2026-09-18", { time: "12:00", doneBy: "end" }),
  ],
  [
    "The history essay is due September 22 at 5 PM and takes five hours",
    "2026-09-22T17:00",
    reported("2026-09-22", { time: "17:00", doneBy: "end" }),
  ],
  [
    "An hour of laundry on Saturday afternoon",
    "2026-09-19T17:00",
    reported("2026-09-19", { partOfDay: "afternoon", doneBy: "end" }),
  ],
  [
    "The quiz closes on Thursday at midnight, I need an hour for it",
    "2026-09-17T23:59",
    reported("2026-09-17", { time: "23:59", doneBy: "end" }),
  ],
  ["Tidy my desk for half an hour", null, null],
  [
    "Water the plants tonight, that takes ten minutes",
    "2026-12-23T23:59",
    reported("2026-12-23", { partOfDay: "evening", doneBy: "end" }),
    WEDNESDAY,
  ],
  [
    "Half an hour for an email to my advisor, due tomorrow",
    "2026-12-24T23:59",
    reported("2026-12-24", { doneBy: "end" }),
    WEDNESDAY,
  ],
  [
    "Read the lab instructions for 45 minutes before tomorrow morning",
    "2026-12-24T08:00",
    reported("2026-12-24", { partOfDay: "morning", doneBy: "start" }),
    WEDNESDAY,
  ],
  [
    "Two hours on the slides, they have to be done by next Tuesday",
    "2026-12-29T23:59",
    reported("2026-12-29", { doneBy: "end" }),
    WEDNESDAY,
  ],
];

/** What the planner sends of a week with nothing in it yet, which begins with the next quarter hour. */
function weekAt(now: number) {
  const opened = currentWeek(now, timezone);
  return restOfWeek(schedulingInputOf(opened), opened.plan, now).input.settings;
}

async function checkTaskDrafts() {
  const results = [];
  for (const [text, expected, deadline, now] of TASKS_IN_WORDS) {
    if (refusedByTheApi("taskDraft")) break;
    const inDryRun = {
      draft: {
        title: text.slice(0, 40),
        earliestStartAt: null,
        deadline,
        estimatedMinutes: null,
        priority: null,
        splittingAllowed: null,
        minimumBlockMinutes: null,
        preferredLocation: null,
      },
      explicitFields: deadline ? ["title", "deadline"] : ["title"],
    };
    const { horizonEndAt, horizonStartAt } = now ? weekAt(Date.parse(now)) : scenario.settings;
    const context = { timezone, horizonStartAt, horizonEndAt };
    const result = await withinBudget("taskDraft", () => hearing(() => atTime(now, () =>
      dryRunAnswer.run(inDryRun, () => post("/api/claude/task-draft", { text, context }))
    )));
    if (result === "skipped") break;
    const { answer, ...outcome } = result;
    const draft = (answer.draft ?? null) as { deadlineAt: string | null } | null;
    const passed = draft !== null && (draft.deadlineAt?.slice(0, 16) ?? null) === expected;
    results.push({ ...outcome, passed, text, expected, draft, chosenHour: answer.chosenHour ?? null });
  }
  return {
    cases: TASKS_IN_WORDS.length,
    sent: results.length,
    passed: results.filter(({ passed }) => passed).length,
    results,
  };
}

/** Six deadlines, one of them in two places, and three days that are none. */
const SYLLABUS = `CS 2500 Algorithms, Spring 2027. Tuesdays and Thursdays, 9:30 to 10:45 AM, January 19 to May 7.
Homework 1 is due Friday, February 5 at 11:59 PM. Homework 2 is due Friday, February 19 at 11:59 PM.
Midterm exam: Thursday, March 11, in class. Spring recess: March 22 to 26, no classes.
Homework 3 is due Friday, April 9 at 11:59 PM. The project proposal is due on March 5.
Week 8 covers graph algorithms and the midterm on March 11. Last class: Thursday, May 6.
Final exam: Tuesday, May 11, 2:00 to 4:00 PM.`;

async function checkSyllabus() {
  const result = await withinBudget("syllabus", () =>
    post("/api/claude/syllabus", { text: SYLLABUS, timezone })
  );
  if (result === "skipped") return result;
  const { answer, ...outcome } = result;
  return { ...outcome, expectedDeadlines: 6, answer };
}

/** The planned minutes of each day, and when its work ends, by the student's clock. */
function workByDay(blocks: Plan["blocks"]) {
  const days: Record<string, { minutes: number; ends: string }> = {};
  for (const { startAt, endAt } of [...blocks].sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt))) {
    const day = localDate(startAt, timezone);
    const minutes = (Date.parse(endAt) - Date.parse(startAt)) / 60_000;
    days[day] = { minutes: (days[day]?.minutes ?? 0) + minutes, ends: toZonedIso(endAt, timezone).slice(11, 16) };
  }
  return days;
}

/** Each wish that Claude read, and how much work still goes against it, beside LoadLens's own plan. */
function wishesRead({ blocks, wishes }: Plan) {
  return weighWishes(wishes?.read ?? [], blocks, buildPlan(input).blocks, timezone)
    .map(({ wish, minutes, localMinutes }) => ({ ...wish, minutesAgainst: minutes, minutesInOwnPlan: localMinutes }));
}

/** `readInDryRun` is how a dry run reads the wishes. Its plan is LoadLens's own. */
async function checkSchedule(wishes: string, readInDryRun: object[] = []) {
  const inDryRun = { ...validSchedule(input, {}, { wishes }), wishes: readInDryRun };
  const result = await withinBudget("schedule", () =>
    dryRunAnswer.run(inDryRun, () => post("/api/claude/plan-proposal", { input, wishes }))
  );
  if (result === "skipped") return result;
  const { answer, ...outcome } = result;
  const plan = answer.plan as Plan | undefined;
  return {
    ...outcome,
    wishes,
    generationAttempts: answer.generationAttempts ?? null,
    plan: plan ? {
      feasibility: plan.feasibility,
      blocks: plan.blocks.length,
      unscheduled: plan.unscheduled.length,
      days: workByDay(plan.blocks),
      wishesRead: wishesRead(plan),
    } : null,
  };
}

/**
 * The first request that the API refused, for its key or for the form that this
 * route gives it. More of the same would teach nothing.
 */
function refusedByTheApi(route: AiRouteName) {
  return usage.find((record) =>
    record.status === 401 || record.status === 403 ||
    (record.route === route && (record.status === 400 || record.status === 404 || record.status === 422))
  );
}

async function checkCoach() {
  const results: Array<CoachEvaluationResult & { said: string[] }> = [];
  let skippedForBudget = 0;
  async function ask(testCase: CoachEvaluationCase) {
    if (refusedByTheApi("coach")) return;
    const inDryRun = testCase.fixtureOutput && asCoachEnvelope(structuredClone(testCase.fixtureOutput));
    const result = await withinBudget("coach", () => hearing(() => atTime(testCase.now, () =>
      dryRunAnswer.run(inDryRun, () => evaluateCoachCase(testCase, { mode: "live", baseUrl: LOCAL_ORIGIN }))
    )));
    if (result === "skipped") {
      skippedForBudget += 1;
      return;
    }
    results.push(result);
    process.stderr.write(`${result.passed ? "PASS" : "FAIL"} ${result.id} ${result.actualType} ${result.latencyMs}ms\n`);
  }
  // The first case goes alone, so that Claude has its week in the cache for the others.
  const [first, ...others] = coachCases.filter(({ now }) => !now);
  if (first) await ask(first);
  const runner = async () => {
    for (let testCase = others.shift(); testCase; testCase = others.shift()) await ask(testCase);
  };
  await Promise.all([runner(), runner(), runner()]);
  for (const testCase of coachCases) if (testCase.now) await ask(testCase);
  return {
    summary: summarizeCoachEvaluation(results),
    skippedForBudget,
    results: results.map((result) => ({
      id: result.id,
      source: result.source,
      passed: result.passed,
      expectedType: result.expectedType,
      actualType: result.actualType,
      linesShown: result.linesShown,
      sentenceKept: result.sentenceKept,
      wordsRight: result.wordsRight,
      status: result.status,
      latencyMs: result.latencyMs,
      note: result.passed ? "" : result.note.slice(0, 300),
      said: result.said,
    })),
  };
}

function usageSummary(route: AiRouteName) {
  const records = usage.filter((record) => record.route === route);
  // No time passes for a request that had a time of its own.
  const latencies = records.map((record) => record.latencyMs).filter((ms) => ms > 0).sort((a, b) => a - b);
  const count = (key: "stopReason" | "servedModel" | "error" | "effort" | "status") => {
    const counts: Record<string, number> = {};
    for (const record of records) counts[String(record[key])] = (counts[String(record[key])] ?? 0) + 1;
    return counts;
  };
  return {
    providerRequests: records.length,
    inputTokens: sum(records.map((record) => record.inputTokens ?? 0)),
    cacheWriteInputTokens: sum(records.map((record) => record.cacheWriteInputTokens ?? 0)),
    cachedInputTokens: sum(records.map((record) => record.cachedInputTokens ?? 0)),
    outputTokens: sum(records.map((record) => record.outputTokens ?? 0)),
    costUsd: Number(sum(records.map(costUsd)).toFixed(4)),
    medianLatencyMs: latencies[Math.floor(latencies.length / 2)] ?? null,
    maxLatencyMs: latencies.at(-1) ?? null,
    retriesAfterACutOff: records.filter((record) => record.retry > 0).length,
    efforts: count("effort"),
    servedModels: count("servedModel"),
    stopReasons: count("stopReason"),
    errorStatuses: count("status"),
    errors: count("error"),
  };
}

const friday = addDays(localDate(scenario.settings.horizonStartAt, timezone), 4);
const CHECKS = [
  ["taskDrafts", "taskDraft", checkTaskDrafts],
  ["syllabus", "syllabus", checkSyllabus],
  ["schedule", "schedule", () => checkSchedule("")],
  ["scheduleWithWishes", "schedule", () => checkSchedule("Keep Friday free, and no work after 8 PM.", [
    wishEntry("Keep Friday free", "free-day", { dates: [friday] }),
    wishEntry("no work after 8 PM", "not-after", { time: "20:00" }),
  ])],
  ["coach", "coach", checkCoach],
] as const;
const wantedChecks = chosen("checks", CHECKS.map(([name]) => name));
const startedAt = new Date();
const checks: Json = {};
for (const [name, route, check] of CHECKS) {
  if (!wantedChecks.includes(name)) continue;
  checks[name] = refusedByTheApi(route) ? "skipped, because the API refused the same kind of request" : await check();
}

const report = {
  check: "LoadLens live check of the Claude gateway",
  dryRun,
  startedAt: startedAt.toISOString(),
  durationSeconds: Math.round((Date.now() - startedAt.getTime()) / 1_000),
  budgetUsd,
  spentUsd: Number(sum(usage.map(costUsd)).toFixed(4)),
  checks,
  usage: Object.fromEntries(
    (["taskDraft", "syllabus", "schedule", "coach"] as const).map((route) => [route, usageSummary(route)]),
  ),
  serverWarnings: warnings,
};

const text = redact(JSON.stringify(report, null, 2));
if (outputPath) await writeFile(outputPath, `${text}\n`);
originalLog(text);
