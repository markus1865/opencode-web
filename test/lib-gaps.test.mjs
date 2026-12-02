import test from "node:test"
import assert from "node:assert/strict"
import { attr, fullStamp, markdown, stamp, titleCase } from "../public/lib.js"

const pad = (value) => String(value).padStart(2, "0")

test("stamp returns an empty string without a usable date", () => {
  assert.equal(stamp(), "")
  assert.equal(stamp(0), "")
  assert.equal(stamp(Number.NaN), "")
  assert.equal(stamp("not a date"), "")
})

test("stamp writes only the time for today", () => {
  const now = new Date()
  const value = stamp(now.getTime())
  assert.equal(value, `${pad(now.getHours())}:${pad(now.getMinutes())}`)
  assert.match(value, /^\d{2}:\d{2}$/)
})

test("stamp writes the date and time for another day", () => {
  const other = new Date()
  other.setDate(other.getDate() - 1)
  const value = stamp(other.getTime())
  assert.match(value, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
})

test("fullStamp returns an empty string without a usable date", () => {
  assert.equal(fullStamp(), "")
  assert.equal(fullStamp(0), "")
  assert.equal(fullStamp(Number.NaN), "")
  assert.equal(fullStamp("not a date"), "")
})

test("markdown renders headings from level one to level four", () => {
  const html = markdown("# one\n## two\n### three\n#### four")
  assert.match(html, /<h1>one<\/h1>/)
  assert.match(html, /<h2>two<\/h2>/)
  assert.match(html, /<h3>three<\/h3>/)
  assert.match(html, /<h4>four<\/h4>/)
  assert.doesNotMatch(html, /<h5/)
})

test("markdown caps a deep heading at level four", () => {
  assert.match(markdown("##### five"), /<h4>five<\/h4>/)
  assert.match(markdown("###### six"), /<h4>six<\/h4>/)
})

test("markdown renders a rule, an unordered list, and a blockquote", () => {
  const html = markdown("---\n\n- one\n- two\n\n> quoted")
  assert.match(html, /<hr \/>/)
  assert.match(html, /<ul><li>one<\/li><li>two<\/li><\/ul>/)
  assert.match(html, /<blockquote><p>quoted<\/p><\/blockquote>/)
})

test("markdown renders nested markdown inside a blockquote", () => {
  const html = markdown("> **bold** and `code`")
  assert.match(html, /<blockquote><p><strong>bold<\/strong> and <code>code<\/code><\/p><\/blockquote>/)
})

test("markdown starts a list after a paragraph", () => {
  const html = markdown("intro\n- one\n- two")
  assert.ok(html.indexOf("<p>intro</p>") >= 0)
  assert.ok(html.indexOf("<p>intro</p>") < html.indexOf("<ul>"))
  assert.match(html, /<ul><li>one<\/li><li>two<\/li><\/ul>/)
})

test("attr escapes only the ampersand and the double quote", () => {
  assert.equal(attr(`a&b"c<d>`), "a&amp;b&quot;c<d>")
  assert.equal(attr(), "")
  assert.equal(attr(null), "")
})

test("titleCase uppercases the start of each word", () => {
  assert.equal(titleCase("hello world"), "Hello World")
  assert.equal(titleCase(null), "")
})
