import assert from "node:assert/strict";
import test from "node:test";
import { wordsAsWritten, wordsOf } from "../lib/loadlens/passages.ts";

const holds = (text: string, passage: string) => wordsOf(text).includes(wordsOf(passage));

test("a passage is found by its whole words, whatever their case and what separates them", () => {
  for (const [text, passage] of [
    ["Keep Friday light,no work after 8pm!", "friday light, no work"],
    ["Essay on Łódź\n  is due", "essay on łódź is DUE"],
    // A PDF can hold two letters as one.
    ["The ﬁnal exam", "final exam"],
  ]) assert.equal(holds(text, passage), true, passage);
  for (const [text, passage] of [
    ["Problem set 31", "problem set 3"],
    ["Keep Friday light", "keep Friday free"],
    ["Keep Friday light", "🙂"],
    ["Keep Friday light", ""],
  ]) assert.equal(holds(text, passage), false, passage);
});

test("in a script without spaces between words each character is a word", () => {
  for (const [text, passage] of [
    ["星期五请轻松一点，晚上八点以后不要安排。", "星期五请轻松"],
    // A line of a PDF ends in the middle of a word.
    ["实验报告将于十月\n十九日截止", "报告将于十月十九日"],
    ["金曜日は軽めで夜は勉強しない", "金曜日は軽め"],
    ["データベースの課題", "データ"],
    ["금요일은 가볍게 해주세요", "금요일"],
    ["ส่งการบ้านวันศุกร์ที่ 14 ตุลาคม", "การบ้านวันศุกร์"],
    ["请在10月14日前提交Lab report 1。", "lab report 1"],
  ]) assert.equal(holds(text, passage), true, passage);
  for (const [text, passage] of [
    ["星期五请轻松一点", "星期六请轻松"],
    ["星期五请轻松一点", "轻松五星期"],
    ["第12回レポート", "第1回"],
    ["提交Lab report 12", "lab report 1"],
  ]) assert.equal(holds(text, passage), false, passage);
});

test("words can be looked up as they are written, since ET is a time zone and et is not", () => {
  const text = "Smith et al. is due at 11:59 PM (EST)";
  assert.equal(wordsAsWritten(text).includes(wordsAsWritten("ET")), false);
  assert.equal(wordsAsWritten(text).includes(wordsAsWritten("EST")), true);
});
