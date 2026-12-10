import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import { escapeHtml, thinkbarState, workbarState } from "../public/lib.js"

const read = (part) => fs.readFileSync(new URL(`../public/js/parts/${part}`, import.meta.url), "utf8")
const events = read("06-events.js")
const data = read("05-data.js")
const sessions = read("04-sessions.js")

function harness() {
  const calls = { scrolls: [], renders: [], selections: [] }
  const state = {
    currentId: "a", questions: new Set(), questionRevision: 0,
    permissions: [], forms: [], formAnswers: {}, formCustom: {},
    messages: [], active: new Set(["a", "b"]), busy: true, sessions: [], archivedSessions: [],
  }
  const nodes = new Map()
  const $ = (selector) => {
    if (!nodes.has(selector)) nodes.set(selector, {
      dataset: {}, innerHTML: "", setAttribute(name, value) { this[name] = value },
      scrollIntoView(options) { calls.scrolls.push({ selector, options }) },
    })
    return nodes.get(selector)
  }
  const pending = []
  const context = vm.createContext({
    state, $, esc: escapeHtml, workbarState, thinkbarState,
    api: (url) => new Promise((resolve, reject) => pending.push({ url, resolve, reject })),
    renderSessions() {}, updateStatus() { context.updateWorkbar() },
    updateHeader() {}, updateEditRun() {},
    renderTimeline(bottom) { calls.renders.push(bottom) }, isStuck: () => false,
    notifyBackground() {},
    selectSession: async (id) => { calls.selections.push(id); state.currentId = id },
    allLoadedSessions: () => [...state.sessions, ...(state.archivedSessions || [])],
    locationQuery: (directory) =>
      directory ? `?location%5Bdirectory%5D=${encodeURIComponent(directory)}` : "",
  })
  vm.runInContext(events, context)
  context.notifyBackground = () => {}
  vm.runInContext(data.slice(data.indexOf("async function loadQuestions()"), data.indexOf("async function fetchMessagePage(")), context)
  vm.runInContext(data.slice(data.indexOf("const questionLoads ="), data.indexOf("async function selectSession(")), context)
  vm.runInContext(sessions.slice(sessions.indexOf("function updateWorkbar()"), sessions.indexOf("function usageParts()")), context)
  vm.runInContext(sessions.slice(sessions.indexOf("function setBusy("), sessions.indexOf("function setConnected(")), context)
  return { context, state, calls, $, pending }
}

const form = (id = "f1", sessionID = "a") => ({ id, sessionID, fields: [] })

function assertWaiting(app) {
  assert.equal(app.$("#workbar").dataset.state, "waiting")
  assert.equal(app.$("#thinkbar").dataset.state, "waiting")
  assert.equal(app.$("#workbar").disabled, false)
  assert.equal(app.$("#thinkbar").disabled, false)
  assert.match(app.$("#thinkbar")["aria-label"], /latest unanswered question/)
}

test("questions stay yellow when working updates arrive later", () => {
  const app = harness()
  app.context.handleEvent({ type: "form.created", data: { form: form("f1", "b") } })
  assertWaiting(app)
  app.context.handleEvent({ type: "session.text.started", data: { sessionID: "a" } })
  assertWaiting(app)
  assert.match(app.$("#workbar")["aria-label"], /latest unanswered question/)
})

test("a stale global snapshot cannot erase a newly arrived question", async () => {
  const app = harness()
  const loading = app.context.loadQuestions()
  app.context.handleEvent({ type: "form.created", data: { form: form("f1", "b") } })
  for (const request of app.pending) request.resolve({ data: [] })
  await loading
  assert.equal(app.state.questions.has("b"), true)
  assertWaiting(app)
})

test("partial session loads do not turn a known waiting session orange", async () => {
  for (const first of ["permission", "form"]) {
    const app = harness()
    app.state.questions.add("a")
    app.context.updateWorkbar()
    app.context.renderQuestions(false)
    assertWaiting(app)
    const permissions = app.context.loadPermissions("a")
    const forms = app.context.loadForms("a")
    const request = app.pending.find((request) => request.url.endsWith(`/${first}`))
    request.resolve({ data: [] })
    await (first === "permission" ? permissions : forms)
    assertWaiting(app)
    const other = app.pending.find((item) => item !== request)
    other.resolve({ data: first === "permission" ? [form()] : [{ id: "p1", sessionID: "a" }] })
    await Promise.all([permissions, forms])
    assertWaiting(app)
  }
})

test("waiting clears only after both session question endpoints confirm no pending items", async () => {
  const app = harness()
  app.state.questions.add("a")
  app.context.updateWorkbar()
  const permissions = app.context.loadPermissions("a")
  const forms = app.context.loadForms("a")
  app.pending[0].resolve({ data: [] })
  await permissions
  assertWaiting(app)
  app.pending[1].resolve({ data: [] })
  await forms
  assert.equal(app.state.questions.has("a"), false)
  assert.equal(app.$("#workbar").dataset.state, "working")
  assert.equal(app.$("#workbar").disabled, true)
})

test("an older session request cannot overwrite a newer pending form", async () => {
  const app = harness()
  const older = app.context.loadForms("a")
  app.context.handleEvent({ type: "form.created", data: { form: form() } })
  app.pending[1].resolve({ data: [form()] })
  await Promise.resolve()
  app.pending[0].resolve({ data: [] })
  await older
  assert.equal(app.state.forms[0].id, "f1")
  assert.equal(app.state.questions.has("a"), true)
  assertWaiting(app)
})

test("new and next question cards scroll into view, repeated renders do not", () => {
  const app = harness()
  app.state.forms = [form()]
  app.context.renderQuestions()
  assert.equal(app.calls.renders.length, 1)
  assert.equal(app.calls.renders[0], true)
  assert.equal(app.calls.scrolls[0].selector, "#questions")
  assert.equal(app.calls.scrolls[0].options.block, "start")
  assert.equal(app.state.stick, false, "a tall question must not be forced back to its bottom")
  app.context.renderQuestions()
  assert.equal(app.calls.scrolls.length, 1)
  app.state.forms = [form("f2")]
  app.context.renderQuestions()
  assert.equal(app.calls.scrolls.length, 2)
})

test("the top bar navigates to the latest pending session, including another question in an existing session", async () => {
  const app = harness()
  app.context.handleEvent({ type: "form.created", data: { form: form("f1", "b") } })
  app.context.handleEvent({ type: "form.created", data: { form: form("f2", "c") } })
  app.context.handleEvent({ type: "form.created", data: { form: form("f3", "b") } })
  const loading = app.context.loadQuestions()
  app.pending[0].resolve({ data: [] })
  app.pending[1].resolve({ data: [form("f1", "b"), form("f2", "c"), form("f3", "b")] })
  await loading
  app.context.selectSession = async (id) => {
    app.calls.selections.push(id)
    app.state.currentId = id
    app.state.forms = [form("f3", id)]
  }
  await app.context.jumpToLatestQuestion()
  assert.deepEqual(app.calls.selections, ["b"])
  assert.equal(app.calls.scrolls.length, 1)
  await app.context.jumpToLatestQuestion()
  assert.deepEqual(app.calls.selections, ["b"], "clicking in the selected session must not reload it")
  assert.equal(app.calls.scrolls.length, 2)
})

test("the bar becomes idle and noninteractive after the final answer", () => {
  const app = harness()
  app.state.questions.add("a")
  app.state.active.clear()
  app.state.busy = false
  app.context.renderQuestions()
  assert.equal(app.$("#workbar").dataset.state, "idle")
  assert.equal(app.$("#workbar").disabled, true)
  assert.equal(app.$("#thinkbar").disabled, true)
})

test("both activity bars are keyboard-accessible buttons wired to question navigation", async () => {
  const html = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8")
  const wiring = read("14-wiring.js")
  const app = harness()
  const handlers = new Map()
  app.context.$ = (selector) => ({
    addEventListener(type, handler) { handlers.set(`${selector}:${type}`, handler) },
  })
  for (const id of ["workbar", "thinkbar"]) {
    assert.match(html, new RegExp(`<button[^>]+id="${id}"[^>]+type="button"`))
    const line = wiring.split("\n").find((line) => line.includes(`$("#${id}").addEventListener("click"`))
    assert.ok(line, `${id} has a click handler`)
    vm.runInContext(line, app.context)
    assert.equal(handlers.get(`#${id}:click`), app.context.jumpToLatestQuestion)
    app.state.questions = new Set(["b"])
    app.state.currentId = "a"
    await handlers.get(`#${id}:click`)()
  }
  assert.deepEqual(app.calls.selections, ["b", "b"])
})

test("question snapshots query every session directory so other projects keep their indicator", async () => {
  const app = harness()
  app.state.sessions = [
    { id: "a", location: { directory: "/one" } },
    { id: "b", location: { directory: "/two" } },
    { id: "c", location: { directory: "/two" } },
  ]
  app.state.questions = new Set(["b"])
  const loading = app.context.loadQuestions()
  assert.equal(app.pending.length, 4, "permissions and forms for each of the two directories")
  const urls = app.pending.map((request) => decodeURIComponent(request.url))
  assert.ok(urls.some((url) => url.startsWith("/api/form") && url.includes("/one")))
  assert.ok(urls.some((url) => url.startsWith("/api/permission/request") && url.includes("/two")))
  for (const request of app.pending) {
    const two = decodeURIComponent(request.url).includes("/two")
    const isForm = request.url.startsWith("/api/form")
    request.resolve({ data: two && isForm ? [form("f9", "b")] : [] })
  }
  await loading
  assert.equal(app.state.questions.has("b"), true)
  assertWaiting(app)
})

test("a failing directory keeps its known questions and a pending-only filter drops answered forms", async () => {
  const app = harness()
  app.state.sessions = [
    { id: "a", location: { directory: "/one" } },
    { id: "b", location: { directory: "/two" } },
  ]
  app.state.questions = new Set(["a", "b"])
  const loading = app.context.loadQuestions()
  for (const request of app.pending) {
    const one = decodeURIComponent(request.url).includes("/one")
    if (one) request.reject(new Error("offline"))
    else request.resolve({ data: request.url.startsWith("/api/form") ? [{ ...form("f1", "b"), state: { status: "replied" } }] : [] })
  }
  await loading
  assert.equal(app.state.questions.has("a"), true, "failed directory is kept")
  assert.equal(app.state.questions.has("b"), false, "answered form is not pending")
})

test("a chosen model survives a session fetch that started before the switch", () => {
  const app = harness()
  vm.runInContext(read("01-head.js").slice(read("01-head.js").indexOf("function sameModel("), read("01-head.js").indexOf("function modelEntry(")), app.context)
  app.state.modelOverrides = new Map()
  app.state.sessions = [{ id: "a", model: { id: "old", providerID: "p", variant: "default" } }]
  const ref = { id: "new", providerID: "p" }
  app.context.setModelOverride("a", ref)
  assert.equal(app.context.currentModel().id, "new")
  app.state.sessions = [{ id: "a", model: { id: "old", providerID: "p", variant: "default" } }]
  app.context.reconcileModelOverrides(app.state.sessions)
  assert.equal(app.context.currentModel().id, "new", "a stale server answer does not revert the display")
  app.state.sessions = [{ id: "a", model: { id: "new", providerID: "p", variant: "default" } }]
  app.context.reconcileModelOverrides(app.state.sessions)
  assert.equal(app.state.modelOverrides.size, 0, "cleared once the server reports the choice")
  assert.equal(app.context.currentModel().id, "new")
})
