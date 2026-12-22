import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import { shouldNotify } from "../public/lib.js"

const read = (part) => fs.readFileSync(new URL(`../public/js/parts/${part}`, import.meta.url), "utf8")

function harness({ stick = false, loadedOlder = false } = {}) {
  const state = {
    currentId: "a", messages: [{ id: "old", type: "user", time: { created: 1 } }],
    active: new Set(["b"]), questions: new Set(), permissions: [], forms: [],
    stick, loadedOlder, loadToken: 0,
  }
  const timeline = { scrollTop: stick ? 1600 : 400, scrollHeight: 2000, clientHeight: 400, addEventListener() {} }
  const anchor = { id: "old", viewportOffset: -20 }
  const calls = { requests: [], notifications: [], anchors: [], queues: [], selections: [], bottoms: 0 }
  const timers = new Map()
  let nextTimer = 0
  const context = vm.createContext({
    state, shouldNotify, URLSearchParams,
    $: () => timeline,
    config: { desktopNotifications: true },
    document: { hidden: false },
    Notification: class {
      static permission = "granted"
      constructor(title, options) { calls.notifications.push({ title, ...options }) }
    },
    tabSession: (id) => ({ title: id }),
    selectSession: (id) => calls.selections.push(id),
    api: async (url) => {
      calls.requests.push(url)
      return { data: [{ id: "new", type: "user", time: { created: 2 } }] }
    },
    setTimeout: (callback) => { const id = ++nextTimer; timers.set(id, callback); return id },
    clearTimeout: (id) => timers.delete(id),
    renderSessions() {}, updateHeader() {}, updateStatus() {}, toast(message) { assert.fail(message) },
    setBusy: (busy, id) => { if (busy) state.active.add(id); else state.active.delete(id) },
    markUnread() {}, clearUnread() {}, loadLimits() {}, refreshSession() {},
    loadQueue: (id) => calls.queues.push(id),
  })
  vm.runInContext(read("02-timeline.js"), context)
  vm.runInContext(read("05-data.js"), context)
  vm.runInContext(read("06-events.js"), context)
  context.loadLimits = () => {}
  context.refreshSession = () => {}
  context.loadQueue = (id) => calls.queues.push(id)
  context.timelineAnchor = () => anchor
  context.paintTimelineAtAnchor = (value) => calls.anchors.push(value)
  context.paintTimelineAtBottom = () => { calls.bottoms += 1; timeline.scrollTop = 1600 }
  context.renderJump = () => {}
  context.renderTodos = () => {}
  return { context, state, timeline, anchor, calls, timers }
}

test("opening a session leaves the session list scroll position unchanged", async () => {
  const data = read("05-data.js")
  const source = data.slice(data.indexOf("async function selectSession("), data.indexOf("function upsertMessage("))
  const list = { scrollTop: 420 }
  const state = {
    currentId: "a", selectToken: 0, sessions: [{ id: "b" }], archivedSessions: [],
    pins: new Set(), collapsedSessions: new Set(), active: new Set(),
  }
  const context = vm.createContext({
    state, window: { innerWidth: 1200 },
    document: { querySelector() { throw new Error("opening must not scroll the active row") } },
    localStorage: { setItem() {} }, backendChoice: () => false,
    backendEnabled: () => true, sessionBackend: () => "opencode", stopDirEdit() {},
    closeModelMenu() {}, closeEffortMenu() {}, closeSessionMenu() {}, closePromptMenu() {},
    closeBtw() {}, closeStash() {}, openTab() {}, clearUnread() {}, recentRootIds: () => new Set(["b"]),
    historyFor: () => [], stashFor: () => "", closeAgentMenu() {}, closeDiff() {},
    renderSessions() { assert.equal(list.scrollTop, 420) },
    renderTimeline() {}, renderQueue() {}, renderUndo() {}, updateHeader() {}, updateStatus() {},
    renderQuestions() {}, renderTabs() {}, revealQuestion() {},
    loadMessages: async () => {}, loadPermissions: async () => {}, loadForms: async () => {},
    loadCommands: async () => {}, loadSkills: async () => {}, loadAgents: async () => {},
    loadModels: async () => {}, loadMcp: async () => {}, loadQueue: async () => {},
    loadVcs: async () => {}, loadLastUser: async () => {},
  })
  vm.runInContext(source, context)
  await context.selectSession("b")
  assert.equal(state.currentId, "b")
  assert.equal(list.scrollTop, 420)
})

test("background completion and permission notifications leave the open chat unchanged", () => {
  for (const type of ["session.execution.succeeded", "session.execution.failed", "session.idle", "permission.asked"]) {
    const app = harness()
    app.context.handleEvent({ type, data: { sessionID: "b" } })
    assert.equal(app.calls.notifications.length, 1, type)
    assert.equal(app.calls.notifications[0].tag, "b")
    assert.equal(app.state.currentId, "a")
    assert.equal(app.timeline.scrollTop, 400)
    assert.equal(app.state.stick, false)
    assert.equal(app.timers.size, 0)
    assert.equal(app.calls.bottoms, 0)
    assert.deepEqual(app.calls.selections, [])
  }
})

test("background inbox events do not reload the open chat", () => {
  for (const type of ["session.inbox.enqueued", "session.inbox.delivered", "session.inbox.cancelled", "session.inbox.delivery.changed"]) {
    const app = harness()
    app.context.handleEvent({ type, data: { sessionID: "b" } })
    assert.equal(app.timers.size, 0, type)
    assert.deepEqual(app.calls.queues, [])
    assert.equal(app.timeline.scrollTop, 400)
    assert.equal(app.state.stick, false)
  }
})

test("current-session inbox delivery still refreshes the queue and messages", async () => {
  const app = harness()
  app.context.handleEvent({ type: "session.inbox.delivered", data: { sessionID: "a" } })
  assert.deepEqual(app.calls.queues, ["a"])
  assert.equal(app.timers.size, 1)
  for (const callback of app.timers.values()) callback()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(app.calls.requests.length, 1)
  assert.match(app.calls.requests[0], /^\/api\/session\/a\/message\?/)
  assert.deepEqual(app.calls.anchors, [app.anchor])
  assert.equal(app.state.stick, false)
  assert.equal(app.calls.bottoms, 0)
})

test("message refreshes preserve the reading anchor with and without older pages", async () => {
  for (const loadedOlder of [false, true]) {
    const app = harness({ loadedOlder })
    await app.context.loadMessages("a")
    assert.deepEqual(app.calls.anchors, [app.anchor])
    assert.equal(app.state.stick, false)
    assert.equal(app.calls.bottoms, 0)
    assert.equal(app.timeline.scrollTop, 400)
    assert.deepEqual(Array.from(app.state.messages, (item) => item.id), loadedOlder ? ["old", "new"] : ["new"])
  }
})

test("message loads still follow the bottom when opening or following a session", async () => {
  for (const stick of [false, true]) {
    const app = harness({ stick })
    app.timeline.scrollTop = 1600
    await app.context.loadMessages("a")
    assert.equal(app.calls.bottoms, 1)
    assert.equal(app.state.stick, true)
    assert.deepEqual(app.calls.anchors, [])
  }
})

test("scrolling up during a message refresh cancels following", async () => {
  const app = harness({ stick: true })
  let finish
  app.context.api = () => new Promise((resolve) => { finish = resolve })
  const loading = app.context.loadMessages("a")
  app.timeline.scrollTop = 400
  app.context.updateTimelineStick()
  finish({ data: [] })
  await loading
  assert.equal(app.state.stick, false)
  assert.deepEqual(app.calls.anchors, [app.anchor])
  assert.equal(app.calls.bottoms, 0)
})
