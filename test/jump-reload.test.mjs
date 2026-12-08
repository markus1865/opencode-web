import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import { offsetAt } from "../public/lib.js"

const sessionsPart = fs.readFileSync(
  new URL("../public/js/parts/04-sessions.js", import.meta.url),
  "utf8",
)
const dataPart = fs.readFileSync(new URL("../public/js/parts/05-data.js", import.meta.url), "utf8")
const jumpStart = sessionsPart.indexOf("function userMessages()")
const jumpEnd = sessionsPart.indexOf("function visibleSessions()")

const user = (id) => ({ id, type: "user" })

function navigationHarness({ messages, index }) {
  const state = { messages }
  const jumps = []
  const context = vm.createContext({ state, offsetAt })
  vm.runInContext(sessionsPart.slice(jumpStart, jumpEnd), context)
  context.currentJumpIndex = () => index
  context.jumpTo = (target) => jumps.push(target)
  return {
    state,
    jumps,
    setLoader(loader) {
      context.loadOlderMessages = loader
    },
    run: (code) => vm.runInContext(code, context),
  }
}

test("Alt+Up at the first loaded prompt loads older messages and jumps past them", async () => {
  const app = navigationHarness({ messages: [user("a"), user("b")], index: 0 })
  let loads = 0
  app.setLoader(async () => {
    loads += 1
    app.state.messages = [user("z"), ...app.state.messages]
    return true
  })
  await app.run("jumpBy(-1)")
  assert.equal(loads, 1)
  assert.deepEqual(app.jumps, [0])
})

test("Alt+Up moves to the previous loaded prompt without a reload", async () => {
  const app = navigationHarness({ messages: [user("a"), user("b")], index: 1 })
  let loads = 0
  app.setLoader(async () => {
    loads += 1
    return false
  })
  await app.run("jumpBy(-1)")
  assert.equal(loads, 0)
  assert.deepEqual(app.jumps, [0])
})

test("Alt+Down never reloads older messages", async () => {
  const app = navigationHarness({ messages: [user("a"), user("b")], index: 0 })
  let loads = 0
  app.setLoader(async () => {
    loads += 1
    return false
  })
  await app.run("jumpBy(1)")
  assert.equal(loads, 0)
  assert.deepEqual(app.jumps, [1])
})

test("Alt+Up keeps the first prompt when no older page exists", async () => {
  const app = navigationHarness({ messages: [user("a"), user("b")], index: 0 })
  app.setLoader(async () => false)
  await app.run("jumpBy(-1)")
  assert.deepEqual(app.jumps, [0])
})

test("jumpIndexAt reports the prompt at the viewport top", () => {
  const app = navigationHarness({ messages: [], index: 0 })
  const users = [{ id: "user-1" }, { id: "user-2" }, { id: "user-3" }]
  const rows = [
    ["user-1", 0],
    ["assistant-1", 1],
    ["user-2", 2],
    ["assistant-2", 3],
    ["user-3", 4],
  ]
  const heights = [100, 400, 100, 400, 100]
  const at = (top) =>
    app.run(
      `jumpIndexAt(${JSON.stringify(users)}, new Map(${JSON.stringify(rows)}), ${JSON.stringify(heights)}, ${top})`,
    )
  assert.equal(at(-10), 0)
  assert.equal(at(480), 0)
  assert.equal(at(486), 1)
  assert.equal(at(995), 2)
  assert.equal(at(5000), 2)
})

test("the current jump follows the last prompt at the bottom, otherwise the viewport top", () => {
  const messages = [user("a"), user("b"), user("c")]
  const timeline = {
    scrollTop: 0,
    scrollHeight: 600,
    clientHeight: 600,
    getBoundingClientRect: () => ({ top: 0 }),
  }
  const body = { getBoundingClientRect: () => ({ top: -timeline.scrollTop }) }
  let current = -1
  const context = vm.createContext({
    state: { messages },
    $: (selector) => (selector === "#timeline" ? timeline : body),
    offsetAt,
    timelineRows: () => messages,
    timelineHeights: () => [200, 200, 200],
  })
  vm.runInContext(sessionsPart.slice(jumpStart, jumpEnd), context)
  context.markJumpCurrent = (index) => { current = index }

  context.updateJumpCurrent(true)
  assert.equal(current, 2, "all prompts fit without scrolling")

  timeline.scrollHeight = 1200
  timeline.scrollTop = 600
  context.updateJumpCurrent(true)
  assert.equal(current, 2, "scrolled to the bottom")

  timeline.scrollTop = 220
  context.updateJumpCurrent(true)
  assert.equal(current, 1, "scrolled away from the bottom")
})

test("loadOlderMessages reports a page that it appended", async () => {
  const state = {
    currentId: "session-1",
    olderCursor: "cursor-1",
    messages: [user("a")],
    loadingOlder: false,
    stick: true,
  }
  const context = vm.createContext({
    state,
    timelineAnchor: () => null,
    renderTimeline() {},
    toast() {},
  })
  vm.runInContext(dataPart, context)
  context.fetchMessagePage = async () => ({ messages: [user("old-2"), user("old-1")], cursor: null })
  const loaded = await vm.runInContext("loadOlderMessages()", context)
  assert.equal(loaded, true)
  assert.deepEqual(
    Array.from(state.messages, (message) => message.id),
    ["old-1", "old-2", "a"],
  )
  assert.equal(state.olderCursor, null)
  assert.equal(state.loadedOlder, true)
})

test("loadOlderMessages reports no page when no cursor remains", async () => {
  const state = {
    currentId: "session-1",
    olderCursor: null,
    messages: [user("a")],
    loadingOlder: false,
    stick: true,
  }
  const context = vm.createContext({ state })
  vm.runInContext(dataPart, context)
  assert.equal(await vm.runInContext("loadOlderMessages()", context), false)
})
