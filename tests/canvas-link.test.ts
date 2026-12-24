import assert from "node:assert/strict";
import test from "node:test";
import { canvasFeedUrl, keptCanvasCalendar } from "../lib/loadlens/canvas-link.ts";

const FEED = "https://school.instructure.com/feeds/calendars/user_Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb3dEf6h.ics";

test("a link as Canvas shows it leads to the calendar", () => {
  assert.equal(canvasFeedUrl(FEED), FEED);
  assert.equal(canvasFeedUrl(`  ${FEED}\n`), FEED);
  // A school may have a name of its own, and a course or a group has a calendar too.
  for (const link of [
    "https://canvas.school.edu/feeds/calendars/enrollment_Ab3dEf6h.ics",
    "https://canvas.lms.xn--p1ai/feeds/calendars/group_membership_Ab3dEf6h.ics",
  ]) {
    assert.equal(canvasFeedUrl(link), link);
  }
});

test("a link for a calendar app, or an old one, is read over https", () => {
  assert.equal(canvasFeedUrl(FEED.replace("https:", "webcal:")), FEED);
  assert.equal(canvasFeedUrl(FEED.replace("https:", "HTTP:")), FEED);
  assert.equal(canvasFeedUrl(FEED.replace("school.instructure.com", "School.Instructure.com")), FEED);
});

test("what a feed does not need is left out", () => {
  assert.equal(canvasFeedUrl(`${FEED}?from=email#top`), FEED);
});

test("anything else is no Canvas link", () => {
  for (const text of [
    "",
    "Chemistry",
    "school.instructure.com/feeds/calendars/user_1.ics",
    "https://school.instructure.com/calendar",
    "https://school.instructure.com/feeds/calendars/user_1",
    "https://school.instructure.com/feeds/calendars/user_1.atom",
    "https://school.instructure.com/feeds/calendars/user_1.ics/more",
    "https://school.instructure.com/feeds/calendars/.ics",
    "https://school.instructure.com/feeds/calendars/a/user_1.ics",
    "https://school.instructure.com/feeds/calendars/../../login.ics",
    "https://school.instructure.com/feeds/calendars/user%2F1.ics",
    "https://school.instructure.com/x/feeds/calendars/user_1.ics",
    "https://calendar.google.com/calendar/ical/someone/private-1/basic.ics",
    "ftp://school.instructure.com/feeds/calendars/user_1.ics",
    "javascript:alert(1)//school.instructure.com/feeds/calendars/user_1.ics",
  ]) {
    assert.equal(canvasFeedUrl(text), null, text);
  }
});

test("a link that does not lead to a name on the internet is refused", () => {
  for (const host of [
    "localhost",
    "canvas",
    "127.0.0.1",
    "0x7f.1",
    "2130706433",
    "169.254.169.254",
    "[::1]",
    "school.instructure.com:8443",
    "student:secret@school.instructure.com",
    "school.instructure.com@127.0.0.1",
    "school.instructure.com.",
  ]) {
    assert.equal(canvasFeedUrl(`https://${host}/feeds/calendars/user_1.ics`), null, host);
  }
});

test("what the browser kept is a Canvas calendar only while its link is one", () => {
  const calendar = { url: FEED, decided: ["2026-12-25T23:59:00-06:00 event-assignment-9"] };
  assert.deepEqual(keptCanvasCalendar(JSON.stringify(calendar)), calendar);
  assert.deepEqual(keptCanvasCalendar(JSON.stringify({ url: FEED })), { url: FEED, decided: [] });
  assert.deepEqual(keptCanvasCalendar(JSON.stringify({ url: FEED, decided: ["a", 1, null] })), { url: FEED, decided: ["a"] });
  for (const text of [null, "", "{", "null", "7", "[]", "{}", '{"url":7}', '{"url":"https://school.instructure.com/calendar"}']) {
    assert.equal(keptCanvasCalendar(text), null, String(text));
  }
});
