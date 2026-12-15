import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import { compareModels, selectableModels } from "../public/lib.js"

const read = (name) => fs.readFileSync(new URL(`../public/js/parts/${name}`, import.meta.url), "utf8")
const data = read("05-data.js")
const models = read("09-models.js")
const events = read("06-events.js")
const promptMenu = read("07-prompt-menu.js")

const modelRefresh = models.slice(
  models.indexOf("async function refreshModels"),
  models.indexOf("function openModelMenu"),
)
const reloadConfig = data.slice(data.indexOf("async function refreshConfiguration"))

const plain = (value) => JSON.parse(JSON.stringify(value))

function fakeNode() {
  return {
    hidden: true,
    value: "",
    textContent: "",
    innerHTML: "",
    title: "",
    buttons: [],
    focus() {},
    contains() {
      return false
    },
    querySelector() {
      return null
    },
    querySelectorAll() {
      return []
    },
  }
}

function modelHarness(handler) {
  const nodes = new Map()
  const $ = (selector) => {
    if (!nodes.has(selector)) nodes.set(selector, fakeNode())
    return nodes.get(selector)
  }
  const state = {
    sessions: [
      {
        id: "session-a",
        location: { directory: "/project/a" },
        model: { providerID: "local", id: "qwen" },
      },
    ],
    currentId: "session-a",
    recentDirs: ["/recent"],
    models: new Map([["old/model", "Old Model"]]),
    modelList: [],
    modelLoadToken: 0,
    modelTimer: null,
  }
  const calls = { api: [], header: 0, status: 0, render: 0 }
  const timerState = { id: 0, pending: new Map() }
  const context = vm.createContext({
    state,
    $,
    selectableModels,
    compareModels,
    URLSearchParams,
    clearTimeout(id) {
      timerState.pending.delete(id)
    },
    setTimeout(callback, delay) {
      const id = ++timerState.id
      timerState.pending.set(id, { callback, delay })
      return id
    },
    updateHeader() {
      calls.header += 1
    },
    updateStatus() {
      calls.status += 1
    },
    renderModelMenu() {
      calls.render += 1
    },
    currentSession() {
      return state.sessions.find((session) => session.id === state.currentId)
    },
    async api(url, options = {}) {
      const entry = { url, method: options.method || "GET" }
      calls.api.push(entry)
      return handler(url, options)
    },
  })
  vm.runInContext([data, modelRefresh, events].join("\n"), context)
  return {
    state,
    $,
    calls,
    timers: timerState,
    run: (code) => vm.runInContext(code, context),
  }
}

test("the model list loads for the active session directory and drops removed models", async () => {
  let list = [
    { id: "qwen", providerID: "local", name: "Qwen", type: "chat" },
    { id: "image", providerID: "local", name: "Image", type: "image" },
  ]
  const app = modelHarness(() => ({ data: list }))
  await app.run("loadModels()")

  assert.equal(app.calls.api.length, 1)
  const request = new URL(app.calls.api[0].url, "http://localhost")
  assert.equal(request.pathname, "/api/model")
  assert.equal(request.searchParams.get("location[directory]"), "/project/a")
  assert.deepEqual(plain(app.state.modelList.map((model) => model.id)), ["qwen"])
  assert.deepEqual([...app.state.models], [["local/qwen", "Qwen"]])

  list = [{ id: "qwen4", providerID: "local", name: "Qwen4", type: "chat" }]
  await app.run("loadModels()")

  assert.deepEqual(plain(app.state.modelList.map((model) => model.id)), ["qwen4"])
  assert.deepEqual([...app.state.models], [["local/qwen4", "Qwen4"]])
})

test("refreshModels updates the header, status, and an open picker", async () => {
  const app = modelHarness(() => ({
    data: [{ id: "qwen4", providerID: "local", name: "Qwen4", type: "chat" }],
  }))
  app.$("#model-menu").hidden = false
  await app.run("refreshModels()")

  assert.equal(app.state.modelList[0].id, "qwen4")
  assert.equal(app.calls.header, 1)
  assert.equal(app.calls.status, 1)
  assert.equal(app.calls.render, 1)
})

test("a model event schedules one catalog refresh", async () => {
  const app = modelHarness(() => ({ data: [] }))
  app.run("handleEvent({ type: 'model.updated', location: { directory: '/elsewhere' }, data: {} })")
  app.run("handleEvent({ type: 'provider.updated', location: { directory: '/elsewhere' }, data: {} })")
  app.run("handleEvent({ type: 'models-dev.refreshed', data: {} })")

  const pending = [...app.timers.pending.values()]
  assert.equal(pending.length, 1)
  assert.equal(pending[0].delay, 200)
  await pending[0].callback()
  assert.equal(app.calls.api.length, 1)
})

test("command updates reload the command list for the active directory", () => {
  const calls = []
  const state = {
    currentId: "session-a",
    sessions: [{ id: "session-a", location: { directory: "/project/a" } }],
  }
  const context = vm.createContext({
    state,
    currentSession() {
      return state.sessions[0]
    },
    scheduleModelRefresh() {},
    loadCommands(directory) {
      calls.push(directory)
    },
  })
  vm.runInContext(events, context)
  vm.runInContext("handleEvent({ type: 'command.updated', location: { directory: '/other' }, data: {} })", context)
  assert.deepEqual(calls, ["/project/a"])
})

function reloadHarness(handler) {
  const state = { currentId: "session-a", sessions: [{ id: "session-a" }] }
  const calls = { api: [], refresh: [], toasts: [] }
  const context = vm.createContext({
    state,
    currentSession() {
      return state.sessions[0]
    },
    async api(url, options = {}) {
      const entry = { url, method: options.method || "GET" }
      calls.api.push(entry)
      return handler(url, options)
    },
    toast(message, kind = "") {
      calls.toasts.push({ message, kind })
    },
    refreshModels(directory) {
      calls.refresh.push(["models", directory])
    },
    loadCommands(directory) {
      calls.refresh.push(["commands", directory])
    },
    loadSkills(directory) {
      calls.refresh.push(["skills", directory])
    },
    loadAgents(directory) {
      calls.refresh.push(["agents", directory])
    },
    loadMcp() {
      calls.refresh.push(["mcp"])
    },
    loadLimits() {
      calls.refresh.push(["limits"])
    },
    refreshSession(id) {
      calls.refresh.push(["session", id])
    },
    loadPermissions(id) {
      calls.refresh.push(["permissions", id])
    },
    loadForms(id) {
      calls.refresh.push(["forms", id])
    },
    loadQuestions() {
      calls.refresh.push(["questions"])
    },
  })
  vm.runInContext(reloadConfig, context)
  return { calls, run: (code) => vm.runInContext(code, context) }
}

test("reloadConfig posts the reload and refreshes the config catalogs", async () => {
  const app = reloadHarness(() => undefined)
  await app.run("reloadConfig()")

  assert.deepEqual(app.calls.api, [{ url: "/api/location/reload", method: "POST" }])
  const names = app.calls.refresh.map((entry) => entry[0])
  for (const name of ["models", "commands", "skills", "agents", "mcp", "limits", "session", "permissions", "forms"]) {
    assert.ok(names.includes(name), `missing refresh for ${name}`)
  }
  assert.deepEqual(app.calls.toasts, [{ message: "Config reloaded", kind: "" }])
})

test("reloadConfig reports a failed reload and does not refresh", async () => {
  const app = reloadHarness(() => {
    throw new Error("503 Service Unavailable")
  })
  await app.run("reloadConfig()")

  assert.deepEqual(app.calls.refresh, [])
  assert.deepEqual(app.calls.toasts, [{ message: "503 Service Unavailable", kind: "error" }])
})

function promptHarness() {
  const state = { currentId: "session-a", sessions: [] }
  const calls = []
  const context = vm.createContext({
    state,
    TABS_LIMIT: 9,
    $() {
      return fakeNode()
    },
    openModelMenu() {
      calls.push("models")
    },
    reloadConfig() {
      calls.push("reload")
    },
    async openConnect(args) {
      calls.push(`connect:${args}`)
    },
  })
  vm.runInContext(promptMenu, context)
  return { calls, run: (code) => vm.runInContext(code, context) }
}

test("the prompt menu lists /models, /reload and /connect and runs them", () => {
  const app = promptHarness()
  const names = app.run("LOCAL_COMMANDS.map((command) => command.name).join(',')")
  assert.match(names, /(^|,)models(,|$)/)
  assert.match(names, /(^|,)reload(,|$)/)
  assert.match(names, /(^|,)connect(,|$)/)

  assert.equal(app.run("runLocalCommand('models')"), true)
  assert.equal(app.run("runLocalCommand('model')"), true)
  assert.equal(app.run("runLocalCommand('reload')"), true)
  assert.equal(app.run("runLocalCommand('connect', 'openai')"), true)
  assert.deepEqual(app.calls, ["models", "models", "reload", "connect:openai"])
})

test("the user guide explains the live model refresh and /reload", () => {
  const guide = fs.readFileSync(new URL("../docs/guide.md", import.meta.url), "utf8")
  assert.match(guide, /`\/models`/)
  assert.match(guide, /`\/reload`/)
  assert.match(guide, /list refreshes when the server reports a model or config change/)
})
