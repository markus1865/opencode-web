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
  const state = { sessions: [], archivedSessions: [], missingParents: new Set() }
  const responses = new Map()
  const calls = []
  const context = vm.createContext({
    state,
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

const ids = (sessions) => sessions.map((session) => session.id)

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
