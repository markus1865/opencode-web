import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"

const part = fs.readFileSync(new URL("../public/js/parts/11-session-actions.js", import.meta.url), "utf8")
const start = part.indexOf("function descendantSessionIDs(")
const end = part.indexOf("async function applySessionDialog")
assert.ok(start >= 0 && end > start, "the session delete functions exist")
const source = part.slice(start, end)
const plain = (value) => JSON.parse(JSON.stringify(value))

function harness({ fail = () => false } = {}) {
  const state = {
    sessions: [],
    archivedSessions: [],
    searchResults: null,
    tabs: [],
    closedTabs: [],
    pins: new Set(),
    unread: new Set(),
  }
  const requests = []
  let loads = 0
  let persistedTabs = 0
  let persistedPins = 0
  let titleUpdates = 0
  const context = vm.createContext({
    state,
    async api(url, options) {
      const id = url.split("/").pop()
      requests.push({ id, method: options.method })
      if (fail(id)) throw new Error("request failed")
      return { data: {} }
    },
    async loadSessions() {
      loads += 1
    },
    persistTabs() {
      persistedTabs += 1
    },
    persistPins() {
      persistedPins += 1
    },
    updateDocumentTitle() {
      titleUpdates += 1
    },
  })
  vm.runInContext(source, context)
  return {
    context,
    state,
    requests,
    get loads() {
      return loads
    },
    get persistedTabs() {
      return persistedTabs
    },
    get persistedPins() {
      return persistedPins
    },
    get titleUpdates() {
      return titleUpdates
    },
  }
}

test("deleteSessionWithSubagents deletes the subagents before the parent", async () => {
  const app = harness()
  app.state.sessions = [
    { id: "root" },
    { id: "child", parentID: "root" },
    { id: "grandchild", parentID: "child" },
    { id: "other" },
  ]
  const deleted = await app.context.deleteSessionWithSubagents("root")
  assert.deepEqual(app.requests, [
    { id: "grandchild", method: "DELETE" },
    { id: "child", method: "DELETE" },
    { id: "root", method: "DELETE" },
  ])
  assert.deepEqual(plain(deleted), ["root", "child", "grandchild"])
})

test("deleteSessionWithSubagents keeps the parent when a subagent delete fails", async () => {
  const app = harness({ fail: (id) => id === "child" })
  app.state.sessions = [
    { id: "root" },
    { id: "child", parentID: "root" },
    { id: "grandchild", parentID: "child" },
  ]
  await assert.rejects(
    app.context.deleteSessionWithSubagents("root"),
    /Deleted 1 of 2 subagents; the session was kept./,
  )
  assert.deepEqual(
    app.requests.map((request) => request.id),
    ["grandchild", "child"],
  )
  assert.equal(app.loads, 1)
})

test("deleteSessionWithSubagents deletes a session without subagents", async () => {
  const app = harness()
  app.state.sessions = [{ id: "root" }]
  const deleted = await app.context.deleteSessionWithSubagents("root")
  assert.deepEqual(app.requests, [{ id: "root", method: "DELETE" }])
  assert.deepEqual(plain(deleted), ["root"])
})

test("removeDeletedSessions clears the session state and the tabs", () => {
  const app = harness()
  app.state.sessions = [{ id: "root" }, { id: "child", parentID: "root" }, { id: "other" }]
  app.state.archivedSessions = [{ id: "archived" }]
  app.state.searchResults = [{ id: "root" }, { id: "other" }]
  app.state.tabs = ["root", "other"]
  app.state.closedTabs = ["child"]
  app.state.pins = new Set(["root", "other"])
  app.state.unread = new Set(["child", "other"])
  app.context.removeDeletedSessions(["root", "child"])
  assert.deepEqual(
    app.state.sessions.map((session) => session.id),
    ["other"],
  )
  assert.deepEqual(
    app.state.archivedSessions.map((session) => session.id),
    ["archived"],
  )
  assert.deepEqual(
    app.state.searchResults.map((session) => session.id),
    ["other"],
  )
  assert.deepEqual(app.state.tabs, ["other"])
  assert.deepEqual(app.state.closedTabs, [])
  assert.deepEqual([...app.state.pins], ["other"])
  assert.deepEqual([...app.state.unread], ["other"])
  assert.equal(app.persistedTabs, 1)
  assert.equal(app.persistedPins, 1)
  assert.equal(app.titleUpdates, 1)
})

test("deleteSessionsWithSubagents deletes a selected family once", async () => {
  const app = harness()
  app.state.sessions = [
    { id: "root" },
    { id: "child", parentID: "root" },
    { id: "other" },
  ]
  const deleted = await app.context.deleteSessionsWithSubagents(["root", "child", "other"])
  assert.deepEqual(app.requests, [
    { id: "child", method: "DELETE" },
    { id: "root", method: "DELETE" },
    { id: "other", method: "DELETE" },
  ])
  assert.deepEqual(plain(deleted), ["root", "child", "other"])
})

test("deleteSessionsWithSubagents deletes a child that has no selected ancestor", async () => {
  const app = harness()
  app.state.sessions = [
    { id: "root" },
    { id: "child", parentID: "root" },
    { id: "grandchild", parentID: "child" },
  ]
  const deleted = await app.context.deleteSessionsWithSubagents(["child"])
  assert.deepEqual(app.requests, [
    { id: "grandchild", method: "DELETE" },
    { id: "child", method: "DELETE" },
  ])
  assert.deepEqual(plain(deleted), ["child", "grandchild"])
})
