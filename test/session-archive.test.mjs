import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import { sortByPrompted } from "../public/lib.js"

const part = fs.readFileSync(new URL("../public/js/parts/11-session-actions.js", import.meta.url), "utf8")
const start = part.indexOf("function descendantSessionIDs(")
const end = part.indexOf("async function applySessionDialog")
assert.ok(start >= 0 && end > start, "the archive functions exist")
const source = part.slice(start, end)

function harness({ fail = () => false } = {}) {
  const state = {
    sessions: [],
    archivedSessions: [],
    currentId: null,
    tabs: [],
    closedTabs: [],
    query: "",
    searchResults: null,
    selectedSessions: new Set(),
    selectionAnchor: null,
    collapsedSessions: new Set(),
  }
  const requests = []
  const toasts = []
  const selections = []
  const pendingChanges = new Map()
  let renders = 0
  let collapseSaves = 0
  const context = vm.createContext({
    state,
    sortByPrompted,
    persistCollapsedSessions() { collapseSaves += 1 },
    sessionArchivePending: new Set(),
    api: async (url, options) => {
      if (fail(url)) throw new Error("request failed")
      const archived = JSON.parse(options.body).archived
      requests.push({ url, archived })
      pendingChanges.set(url.split("/").pop(), archived)
      return { data: {} }
    },
    toast(message, kind = "") {
      toasts.push({ message, kind })
    },
    async loadSessions() {
      for (const [id, archived] of pendingChanges) {
        const all = [...state.sessions, ...state.archivedSessions]
        const session = all.find((item) => item.id === id)
        if (!session) continue
        state.sessions = state.sessions.filter((item) => item.id !== id)
        state.archivedSessions = state.archivedSessions.filter((item) => item.id !== id)
        if (archived) state.archivedSessions.push(session)
        else state.sessions.push(session)
      }
      pendingChanges.clear()
    },
    async searchSessions() {},
    async selectSession(id) {
      state.currentId = id
      selections.push(id)
      if (!state.tabs.includes(id)) state.tabs.push(id)
    },
    clearCurrent() {
      state.currentId = null
      selections.push(null)
    },
    closeTabs(ids) {
      const targets = new Set(ids)
      const closed = state.tabs.filter((id) => targets.has(id))
      state.tabs = state.tabs.filter((id) => !targets.has(id))
      state.closedTabs.push(...closed)
    },
    resetSessionSelection() {
      state.selectedSessions.clear()
      state.selectionAnchor = null
    },
    renderSessions() {
      renders += 1
    },
  })
  vm.runInContext(source, context)
  return { context, state, requests, toasts, selections, get renders() { return renders }, get collapseSaves() { return collapseSaves } }
}

test("setSessionArchived archives active descendants", async () => {
  const app = harness()
  app.state.sessions = [
    { id: "root" },
    { id: "child", parentID: "root" },
    { id: "grandchild", parentID: "child" },
    { id: "other" },
  ]
  await app.context.setSessionArchived("root", true)
  assert.deepEqual(app.requests, [
    { url: "/api/session/root", archived: true },
    { url: "/api/session/child", archived: true },
    { url: "/api/session/grandchild", archived: true },
  ])
  assert.deepEqual(app.toasts, [{ message: "Session and 2 subagents archived", kind: "" }])
  assert.deepEqual(
    app.state.sessions.map((session) => session.id),
    ["other"],
  )
  assert.deepEqual(
    app.state.archivedSessions.map((session) => session.id),
    ["root", "child", "grandchild"],
  )
})

test("setSessionArchived restores an archived search result", async () => {
  const app = harness()
  app.state.searchResults = [{ id: "old", time: { archived: 10 } }]
  await app.context.setSessionArchived("old", false)
  assert.deepEqual(app.requests, [{ url: "/api/session/old", archived: false }])
})

test("setSessionArchived restores archived descendants", async () => {
  const app = harness()
  app.state.sessions = [{ id: "other" }]
  app.state.archivedSessions = [
    { id: "root" },
    { id: "child", parentID: "root" },
    { id: "grandchild", parentID: "child" },
  ]
  await app.context.setSessionArchived("root", false)
  assert.deepEqual(app.requests, [
    { url: "/api/session/root", archived: false },
    { url: "/api/session/child", archived: false },
    { url: "/api/session/grandchild", archived: false },
  ])
  assert.deepEqual(app.toasts, [{ message: "Session and 2 subagents restored", kind: "" }])
  assert.equal(app.state.archivedSessions.length, 0)
})

test("setSessionArchived skips descendants already in the target state", async () => {
  const app = harness()
  app.state.sessions = [{ id: "root" }]
  app.state.archivedSessions = [{ id: "child", parentID: "root" }]
  await app.context.setSessionArchived("root", true)
  assert.deepEqual(app.requests, [{ url: "/api/session/root", archived: true }])
  assert.deepEqual(app.toasts, [{ message: "Session archived", kind: "" }])
})

test("setSessionArchived reports a session already in the target state", async () => {
  const app = harness()
  app.state.archivedSessions = [{ id: "root" }]
  await app.context.setSessionArchived("root", true)
  assert.deepEqual(app.requests, [])
  assert.deepEqual(app.toasts, [{ message: "Session is already archived", kind: "" }])
})

test("setSessionArchived switches away from a current child", async () => {
  const app = harness()
  app.state.sessions = [{ id: "root" }, { id: "child", parentID: "root" }, { id: "other" }]
  app.state.currentId = "child"
  await app.context.setSessionArchived("root", true)
  assert.equal(app.state.currentId, "other")
  assert.deepEqual(app.selections, ["other"])
})

test("setSessionArchived closes the tab of the archived session", async () => {
  const app = harness()
  app.state.sessions = [{ id: "root" }, { id: "other" }]
  app.state.currentId = "other"
  app.state.tabs = ["root", "other"]
  await app.context.setSessionArchived("root", true)
  assert.deepEqual(app.state.tabs, ["other"])
  assert.deepEqual(app.state.closedTabs, ["root"])
  assert.deepEqual(app.selections, [])
})

test("setSessionArchived closes the tabs of the archived subagents", async () => {
  const app = harness()
  app.state.sessions = [{ id: "root" }, { id: "child", parentID: "root" }, { id: "other" }]
  app.state.currentId = "other"
  app.state.tabs = ["root", "child", "other"]
  await app.context.setSessionArchived("root", true)
  assert.deepEqual(app.state.tabs, ["other"])
  assert.deepEqual(app.state.closedTabs, ["root", "child"])
})

test("setSessionArchived selects the newest active session when the current tab closes", async () => {
  const app = harness()
  app.state.sessions = [{ id: "root" }, { id: "newer" }, { id: "older" }]
  app.state.currentId = "root"
  app.state.tabs = ["root"]
  await app.context.setSessionArchived("root", true)
  assert.deepEqual(app.state.tabs, ["newer"])
  assert.equal(app.state.currentId, "newer")
  assert.deepEqual(app.selections, ["newer"])
})

test("archive skips subagent tabs and collapses the selected parent", async () => {
  const app = harness()
  app.state.sessions = [
    { id: "current" },
    { id: "child", parentID: "parent", time: { busy: 100 } },
    { id: "parent", time: { busy: 20 } },
    { id: "other", time: { busy: 10 } },
  ]
  app.state.currentId = "current"
  app.state.tabs = ["current", "child", "parent", "other"]
  await app.context.setSessionArchived("current", true)
  assert.deepEqual(app.selections, ["parent"])
  assert.equal(app.state.collapsedSessions.has("parent"), true)
  assert.equal(app.state.collapsedSessions.has("other"), false)
  assert.equal(app.collapseSaves, 1)
  assert.ok(app.state.tabs.includes("child"))
})

test("archive selects the most recent parent rather than a more recent subagent", async () => {
  const app = harness()
  app.state.sessions = [
    { id: "current" },
    { id: "child", parentID: "older", time: { busy: 100 } },
    { id: "older", time: { busy: 10 } },
    { id: "newer", time: { busy: 20 } },
  ]
  app.state.currentId = "current"
  app.state.tabs = ["current", "child"]
  app.state.collapsedSessions.add("newer")
  await app.context.setSessionArchived("current", true)
  assert.deepEqual(app.selections, ["newer"])
  assert.equal(app.state.collapsedSessions.has("newer"), true)
  assert.equal(app.collapseSaves, 0)
})

test("archive clears the current session when only subagents remain", async () => {
  const app = harness()
  app.state.sessions = [{ id: "current" }, { id: "orphan", parentID: "archived-parent" }]
  app.state.currentId = "current"
  app.state.tabs = ["current", "orphan"]
  await app.context.setSessionArchived("current", true)
  assert.deepEqual(app.selections, [null])
  assert.equal(app.state.currentId, null)
  assert.equal(app.collapseSaves, 0)
})

test("archive selected uses the same parent-only fallback", async () => {
  const app = harness()
  app.state.sessions = [{ id: "current" }, { id: "child", parentID: "parent" }, { id: "parent" }]
  app.state.currentId = "current"
  app.state.tabs = ["current", "child"]
  app.state.selectedSessions.add("current")
  await app.context.archiveSelectedSessions()
  assert.deepEqual(app.selections, ["parent"])
  assert.equal(app.state.collapsedSessions.has("parent"), true)
})

test("setSessionArchived keeps a current child that did not archive", async () => {
  const app = harness({ fail: (url) => url.endsWith("/child") })
  app.state.sessions = [{ id: "root" }, { id: "child", parentID: "root" }, { id: "other" }]
  app.state.currentId = "child"
  await app.context.setSessionArchived("root", true)
  assert.equal(app.state.currentId, "child")
  assert.deepEqual(app.selections, [])
  assert.deepEqual(app.toasts, [
    { message: "Archived 1 of 2 sessions; 1 failed.", kind: "error" },
  ])
})

test("setSessionArchived reports a partial failure", async () => {
  const app = harness({ fail: (url) => url.endsWith("/child") })
  app.state.sessions = [{ id: "root" }, { id: "child", parentID: "root" }]
  await app.context.setSessionArchived("root", true)
  assert.deepEqual(app.toasts, [
    { message: "Archived 1 of 2 sessions; 1 failed.", kind: "error" },
  ])
})

test("archiveSelectedSessions archives each selected family and clears the selection", async () => {
  const app = harness()
  app.state.sessions = [
    { id: "root" },
    { id: "child", parentID: "root" },
    { id: "other" },
  ]
  app.state.selectedSessions = new Set(["root", "other"])
  await app.context.archiveSelectedSessions()
  assert.deepEqual(app.requests, [
    { url: "/api/session/root", archived: true },
    { url: "/api/session/child", archived: true },
    { url: "/api/session/other", archived: true },
  ])
  assert.deepEqual(app.toasts, [{ message: "Archived 3 sessions", kind: "" }])
  assert.deepEqual([...app.state.selectedSessions], [])
  assert.ok(app.renders > 0)
})

test("archiveSelectedSessions skips sessions that are already archived", async () => {
  const app = harness()
  app.state.archivedSessions = [{ id: "old" }]
  app.state.selectedSessions = new Set(["old"])
  await app.context.archiveSelectedSessions()
  assert.deepEqual(app.requests, [])
  assert.deepEqual(app.toasts, [{ message: "Selected sessions are already archived", kind: "" }])
})
