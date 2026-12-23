import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import { backendHelpers } from "./backend-helpers.mjs"

const part = fs.readFileSync(new URL("../public/js/parts/05-data.js", import.meta.url), "utf8")
const start = part.indexOf("function allLoadedSessions()")
const end = part.indexOf("async function selectSession(")
assert.ok(start >= 0 && end > start, "the parent loading functions exist")
const source = part.slice(start, end)

function harness() {
  const state = {
    sessions: [], archivedSessions: [], missingParents: new Set(), sessionLoadToken: 0,
    sessionPages: { active: { limit: 3, more: false }, archived: { limit: 3, more: false } },
  }
  const responses = new Map()
  const calls = []
  const context = vm.createContext({
    state,
    config: { sessionPageSize: 3 },
    async api(url) {
      const id = url.split("/").pop()
      calls.push(id)
      const response = responses.get(id)
      if (response instanceof Error) throw response
      return { data: response }
    },
  })
  vm.runInContext(backendHelpers + source, context)
  return { context, state, responses, calls }
}

const ids = (sessions) => Array.from(sessions, (session) => session.id)

test("loadSessions filters disabled backends before selecting a session", async () => {
  const app = harness()
  app.state.backendEnabled = { opencode: false }
  app.state.currentId = null
  app.context.api = async (url) => ({ data: url.includes("archived=true")
    ? [{ id: "ses_old" }, { id: "cop_old" }]
    : [{ id: "ses_1" }, { id: "cop_1" }] })
  app.context.reconcileModelOverrides = () => {}
  app.context.seedRecentDirs = () => {}
  app.context.renderSessions = () => {}
  const selected = []
  app.context.selectSession = async (id) => selected.push(id)
  await app.context.loadSessions(true)
  assert.deepEqual(ids(app.state.sessions), ["cop_1"])
  assert.deepEqual(ids(app.state.archivedSessions), ["cop_old"])
  assert.deepEqual(selected, ["cop_1"])
})

test("archive refresh can preserve a missing current session for its own fallback", async () => {
  const app = harness()
  app.state.currentId = "missing"
  app.context.api = async (url) => {
    if (url === "/api/session/missing") throw new Error("404 Not Found")
    return { data: url.includes("archived=true") ? [] : [{ id: "child", parentID: "parent" }, { id: "parent" }] }
  }
  app.context.reconcileModelOverrides = () => {}
  app.context.seedRecentDirs = () => {}
  app.context.renderSessions = () => {}
  const selected = []
  app.context.selectSession = async (id) => selected.push(id)
  assert.equal(await app.context.loadSessions(false, { preserveCurrent: true }), true)
  assert.equal(app.state.currentId, "missing")
  assert.deepEqual(selected, [])
  await app.context.loadSessions(false)
  assert.deepEqual(selected, ["child"])
})

test("sessionWindow follows OpenCode cursors and detects the last page", async () => {
  const app = harness()
  const urls = []
  app.context.api = async (url) => {
    urls.push(url)
    if (!url.includes("cursor=")) return { data: [{ id: "a" }, { id: "b" }], cursor: { next: "next 1" } }
    return { data: [{ id: "c" }, { id: "d" }], cursor: { next: null } }
  }
  const first = await app.context.sessionWindow(true, 3)
  assert.deepEqual(ids(first.sessions), ["a", "b", "c"])
  assert.equal(first.more, true)
  assert.match(urls[0], /limit=4&order=desc&archived=true/)
  assert.match(urls[1], /cursor=next%201/)
  const all = await app.context.sessionWindow(true, 6)
  assert.deepEqual(ids(all.sessions), ["a", "b", "c", "d"])
  assert.equal(all.more, false)
})

test("sessionWindow stops when an end cursor leads to an empty page", async () => {
  const app = harness()
  app.context.api = async (url) => url.includes("cursor=")
    ? { data: [], cursor: { next: null } }
    : { data: [{ id: "a" }], cursor: { next: "end" } }
  const result = await app.context.sessionWindow(true, 3)
  assert.deepEqual(ids(result.sessions), ["a"])
  assert.equal(result.more, false)
})

test("sessionWindow detects a repeated cursor", async () => {
  const app = harness()
  app.context.api = async () => ({ data: [{ id: "a" }], cursor: { next: "same" } })
  await assert.rejects(app.context.sessionWindow(false, 3), /pagination did not advance/)
})

test("load more grows only the chosen window and keeps it on refresh", async () => {
  const app = harness()
  const requests = []
  app.context.api = async (url) => {
    requests.push(url)
    const archived = url.includes("archived=true")
    const limit = Number(new URL(url, "http://localhost").searchParams.get("limit"))
    const data = (archived ? ["a", "b", "c", "d", "e"] : ["x"]).slice(0, limit).map((id) => ({ id }))
    return { data, more: false }
  }
  app.context.reconcileModelOverrides = () => {}
  app.context.seedRecentDirs = () => {}
  app.context.renderSessions = () => {}
  await app.context.loadSessions(false)
  assert.equal(app.state.sessionPages.archived.more, true)
  await app.context.loadMoreSessions("archived")
  assert.equal(app.state.sessionPages.archived.limit, 6)
  assert.equal(app.state.sessionPages.active.limit, 3)
  assert.equal(app.state.sessionPages.archived.more, false)
  assert.deepEqual(ids(app.state.archivedSessions), ["a", "b", "c", "d", "e"])
  await app.context.loadSessions(false)
  assert.ok(requests.filter((url) => url.includes("limit=7") && url.includes("archived=true")).length >= 2)
})

test("a failed load more keeps the existing sessions and window size", async () => {
  const app = harness()
  app.state.sessions = [{ id: "kept" }]
  app.state.sessionPages.active.more = true
  app.context.api = async () => { throw new Error("offline") }
  app.context.renderSessions = () => {}
  const messages = []
  app.context.toast = (message) => messages.push(message)
  await app.context.loadMoreSessions("active")
  assert.deepEqual(ids(app.state.sessions), ["kept"])
  assert.equal(app.state.sessionPages.active.limit, 3)
  assert.equal(app.state.sessionPages.active.loading, false)
  assert.deepEqual(messages, ["Could not load more sessions"])
})

test("loadMissingParents adds an archived parent outside the list", async () => {
  const app = harness()
  app.state.sessions = [{ id: "child", parentID: "archived-root" }]
  app.responses.set("archived-root", { id: "archived-root", time: { archived: 1 } })
  await app.context.loadMissingParents()
  assert.deepEqual(ids(app.state.sessions), ["child"])
  assert.deepEqual(ids(app.state.archivedSessions), ["archived-root"])
  assert.deepEqual(app.calls, ["archived-root"])
  await app.context.loadMissingParents()
  assert.deepEqual(app.calls, ["archived-root"])
})

test("loadMissingParents follows a parent chain", async () => {
  const app = harness()
  app.state.sessions = [{ id: "child", parentID: "parent" }]
  app.responses.set("parent", { id: "parent", parentID: "root" })
  app.responses.set("root", { id: "root", time: { archived: 1 } })
  await app.context.loadMissingParents()
  assert.deepEqual(ids(app.state.sessions), ["child", "parent"])
  assert.deepEqual(ids(app.state.archivedSessions), ["root"])
  assert.deepEqual(app.calls, ["parent", "root"])
})

test("loadMissingParents remembers a parent that does not exist", async () => {
  const app = harness()
  app.state.sessions = [{ id: "orphan", parentID: "gone" }]
  app.responses.set("gone", new Error("404 Not Found"))
  await app.context.loadMissingParents()
  assert.deepEqual([...app.state.missingParents], ["gone"])
  await app.context.loadMissingParents()
  assert.deepEqual(app.calls, ["gone"])
})

test("loadMissingParents keeps a failed request out of the missing list", async () => {
  const app = harness()
  app.state.sessions = [{ id: "child", parentID: "busy" }]
  app.responses.set("busy", new Error("500 Server Error"))
  await app.context.loadMissingParents()
  await app.context.loadMissingParents()
  assert.deepEqual([...app.state.missingParents], [])
  assert.deepEqual(app.calls, ["busy", "busy"])
})

test("loadMissingParents does nothing when every parent is loaded", async () => {
  const app = harness()
  app.state.sessions = [
    { id: "root" },
    { id: "child", parentID: "root" },
  ]
  await app.context.loadMissingParents()
  assert.deepEqual(app.calls, [])
})
