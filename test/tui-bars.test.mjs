import test from "node:test"
import assert from "node:assert/strict"
import { barStates, stripeBands, DEFAULT_STRIPE_RATIO } from "../tui/bars.js"

const sessions = [{ id: "a" }, { id: "b" }]

function statuses(running) {
  return (id) => (running.includes(id) ? "running" : "idle")
}

function pendings(waiting) {
  return (id) => waiting.includes(id)
}

function states({ running = [], waiting = [], currentID = undefined } = {}) {
  return barStates({
    sessions,
    currentID,
    statusOf: statuses(running),
    pendingOf: pendings(waiting),
  })
}

test("the global bar is idle when no session works or waits", () => {
  assert.equal(states().global, "idle")
})

test("the global bar works when another session runs", () => {
  assert.equal(states({ running: ["b"], currentID: "a" }).global, "working")
})

test("the global bar waits when any session waits, even while another runs", () => {
  assert.equal(states({ running: ["b"], waiting: ["a"], currentID: "a" }).global, "waiting")
})

test("the session bar thinks only while the open session runs", () => {
  assert.equal(states({ running: ["a"], currentID: "a" }).session, "thinking")
  assert.equal(states({ running: ["b"], currentID: "a" }).session, "idle")
})

test("the session bar waits when the open session waits", () => {
  assert.equal(states({ running: ["a"], waiting: ["a"], currentID: "a" }).session, "waiting")
})

test("the session bar stays idle without an open session", () => {
  assert.equal(states({ running: ["a"] }).session, "idle")
  assert.equal(states({ running: ["a"], waiting: ["a"] }).session, "idle")
})

test("stripe bands alternate from orange to ink", () => {
  assert.deepEqual(stripeBands(6, 3), ["orange", "orange", "orange", "ink", "ink", "ink"])
  assert.deepEqual(stripeBands(6, 1), ["orange", "ink", "orange", "ink", "orange", "ink"])
})

test("stripe bands repeat for a width that is not a whole band", () => {
  assert.deepEqual(stripeBands(4, 3), ["orange", "orange", "orange", "ink"])
})

test("stripe bands use the default ratio and never divide by zero", () => {
  assert.deepEqual(stripeBands(DEFAULT_STRIPE_RATIO, 0), stripeBands(DEFAULT_STRIPE_RATIO, DEFAULT_STRIPE_RATIO))
  assert.deepEqual(stripeBands(2, -4), stripeBands(2, 1))
})

test("stripe bands return no columns for no width", () => {
  assert.deepEqual(stripeBands(0), [])
  assert.deepEqual(stripeBands(-5), [])
})
