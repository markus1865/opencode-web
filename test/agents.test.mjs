import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import { escapeHtml, titleCase } from "../public/lib.js"
import { backendHelpers } from "./backend-helpers.mjs"

const read = (name) => fs.readFileSync(new URL(`../public/js/parts/${name}`, import.meta.url), "utf8")
const sessions = read("04-sessions.js")
const header = sessions.slice(sessions.indexOf("function updateHeader()"), sessions.indexOf("const frames ="))
const models = read("09-models.js")
const agents = models.slice(models.indexOf("function currentAgent()"), models.indexOf("/* ------------------------------- fork, compact"))
const source = [backendHelpers, read("05-data.js"), agents, read("06-events.js"), header].join("\n")
const plain = (value) => JSON.parse(JSON.stringify(value))
const myAgent = { id: "MyAgent", name: "MyAgent", description: "Local agent", mode: "primary", hidden: false }

function harness(api = async () => ({ data: [] })) {
  const nodes = new Map()
  const $ = (selector) => {
    if (!nodes.has(selector)) nodes.set(selector, {
      hidden: true, innerHTML: "", textContent: "", title: "", dataset: {},
      querySelector() { return null }, focus() {}, contains() { return false }, setAttribute() {},
    })
    return nodes.get(selector)
  }
  const state = {
    sessions: [{ id: "session-a", agent: "MyAgent", location: { directory: "/project/logVault" } }],
    currentId: "session-a", recentDirs: ["/recent"], messages: [],
    agents: [], agentDirectory: null, agentLoadToken: 0,
  }
  const toasts = []
  const context = vm.createContext({
    state, $, api, URLSearchParams, esc: escapeHtml, titleCase, document: { activeElement: null },
    currentSession() { return state.sessions.find((session) => session.id === state.currentId) },
    currentModel() { return null }, modelVariants() { return [] }, reconcileModelOverrides() {},
    closeModelMenu() {}, closeEffortMenu() {},
    renderUndo() {}, renderTabs() {}, updateStatus() {}, scheduleSessions() {},
    toast(message) { toasts.push(message) }, clearTimeout, setTimeout,
  })
  vm.runInContext(source, context)
  return { context, state, $, toasts, run: (code) => vm.runInContext(code, context) }
}

test("agent discovery queries the session directory and preserves IDs, names and primary/all modes", async () => {
  const calls = []
  const list = [myAgent, { id: "team/reviewer", name: "Team Reviewer", mode: "all" },
    { id: "default-mode" }, { id: "child", mode: "subagent" },
    { id: "hidden", mode: "primary", hidden: true }, { id: "unknown", mode: "unsupported" },
    null, { name: "No ID" }]
  const app = harness(async (url) => { calls.push(url); return { data: list } })
  await app.run("loadAgents()")
  const url = new URL(calls[0], "http://localhost")
  assert.equal(url.pathname, "/api/agent")
  assert.equal(url.searchParams.get("location[directory]"), "/project/logVault")
  assert.deepEqual(plain(app.state.agents), list.slice(0, 3))
  assert.equal(app.$("#agent-pill").textContent, "MyAgent")
})

test("agent discovery falls back to recent directory then backend default without a session", async () => {
  const calls = []
  const app = harness(async (url) => { calls.push(url); return { data: [] } })
  app.state.currentId = null
  await app.run("loadAgents()")
  assert.equal(new URL(calls[0], "http://localhost").searchParams.get("location[directory]"), "/recent")
  app.state.recentDirs = []
  await app.run("loadAgents()")
  assert.equal(calls[1], "/api/agent")
})

test("directory changes clear stale agents and older discovery responses cannot overwrite the active list", async () => {
  const pending = []
  const app = harness(() => new Promise((resolve, reject) => pending.push({ resolve, reject })))
  app.state.agents = [myAgent]
  app.state.agentDirectory = "/project/logVault"
  const first = app.run("loadAgents()")
  app.state.sessions[0].location.directory = "/project/b"
  const second = app.run("loadAgents()")
  assert.deepEqual(plain(app.state.agents), [])
  pending[1].resolve({ data: [{ id: "b-only", mode: "all" }] })
  await second
  pending[0].resolve({ data: [myAgent] })
  await first
  assert.equal(app.state.agents[0].id, "b-only")
  assert.equal(app.state.agentDirectory, "/project/b")
})

test("late failures and session switches cannot clear or populate another session's agents", async () => {
  for (const fail of [false, true]) {
    let finish
    const app = harness(() => new Promise((resolve, reject) => { finish = fail ? reject : resolve }))
    const first = app.run("loadAgents()")
    app.state.currentId = "session-b"
    app.state.agents = [{ id: "b-only" }]
    finish(fail ? new Error("offline") : { data: [myAgent] })
    await first
    assert.equal(app.state.agents[0].id, "b-only")
  }
})

test("a directory change before the replacement query starts invalidates pending discovery", async () => {
  let finish
  const app = harness(() => new Promise((resolve) => { finish = resolve }))
  const pending = app.run("loadAgents()")
  app.state.sessions[0].location.directory = "/project/b"
  finish({ data: [myAgent] })
  await pending
  assert.deepEqual(plain(app.state.agents), [])
})

test("failed or malformed discovery clears stale agents", async () => {
  const app = harness(async () => { throw new Error("offline") })
  app.state.agents = [myAgent]
  await app.run("loadAgents()")
  assert.deepEqual(plain(app.state.agents), [])
  app.state.agents = [myAgent]
  app.context.api = async () => ({ data: {} })
  await app.run("loadAgents()")
  assert.deepEqual(plain(app.state.agents), [])
})

test("opening the agent picker refreshes directory-local discovery and live updates rerender the open picker", async () => {
  let finish
  const app = harness(() => new Promise((resolve) => { finish = resolve }))
  app.run("openAgentMenu()")
  assert.equal(app.$("#agent-menu").hidden, false)
  finish({ data: [myAgent] })
  await new Promise((resolve) => setImmediate(resolve))
  assert.match(app.$("#agent-menu").innerHTML, /data-agent="MyAgent"/)
  assert.match(app.$("#agent-menu").innerHTML, /<span>MyAgent<\/span>/)
  app.run("closeAgentMenu()")
  app.run("handleEvent({ type: 'agent.updated', data: {} })")
  finish({ data: [{ id: "explicit-id", name: "Friendly & Exact", mode: "all" }] })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(app.state.agents[0].id, "explicit-id")
  assert.equal(app.$("#agent-menu").hidden, true)
})

test("asynchronous picker refresh preserves the user's focused agent and uses a fallback if it disappears", async () => {
  let finish
  const app = harness(() => new Promise((resolve) => { finish = resolve }))
  const menu = app.$("#agent-menu")
  const document = app.context.document
  let html = ""
  let buttons = []
  Object.defineProperty(menu, "innerHTML", {
    get() { return html },
    set(value) {
      if (buttons.includes(document.activeElement)) document.activeElement = null
      html = value
      buttons = [...html.matchAll(/class="effort-item ([^"]*)" data-agent="([^"]+)"/g)].map((match) => ({
        current: match[1].includes("current"), dataset: { agent: match[2] },
        focus() { document.activeElement = this },
      }))
    },
  })
  menu.contains = (node) => buttons.includes(node)
  menu.querySelectorAll = () => buttons
  menu.querySelector = (selector) => selector === ".current" ? buttons.find((button) => button.current) : buttons[0]
  app.$("#agent-pill").focus = function () { document.activeElement = this }
  const other = { id: "team/reviewer", name: "Team Reviewer", mode: "all" }
  app.state.agents = [myAgent, other]
  app.state.agentDirectory = "/project/logVault"
  app.run("openAgentMenu()")
  assert.equal(document.activeElement.dataset.agent, "MyAgent")
  buttons[1].focus()
  const originalNode = document.activeElement
  finish({ data: [myAgent, other] })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(document.activeElement.dataset.agent, "team/reviewer")
  assert.notEqual(document.activeElement, originalNode)
  app.run("handleEvent({ type: 'agent.updated', data: {} })")
  finish({ data: [myAgent] })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(document.activeElement.dataset.agent, "MyAgent")
  app.run("handleEvent({ type: 'agent.updated', data: {} })")
  finish({ data: [] })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(document.activeElement, app.$("#agent-pill"))
})

test("agent.updated always queries the active directory, not another event's location", async () => {
  const calls = []
  const app = harness(async (url) => { calls.push(url); return { data: [myAgent] } })
  app.run("handleEvent({ type: 'agent.updated', location: { directory: '/other' }, data: {} })")
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(new URL(calls[0], "http://localhost").searchParams.get("location[directory]"), "/project/logVault")
})

test("external session moves refresh directory-local agents without changing the selected agent", async () => {
  const calls = []
  const app = harness(async (url) => {
    calls.push(url)
    return url.startsWith("/api/agent") ? { data: [myAgent] } :
      { data: { id: "session-a", agent: "MyAgent", location: { directory: "/project/b" } } }
  })
  app.run("handleEvent({ type: 'session.moved', data: { sessionID: 'session-a' } })")
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(new URL(calls[1], "http://localhost").searchParams.get("location[directory]"), "/project/b")
  assert.equal(app.state.sessions[0].agent, "MyAgent")
})

test("agent.updated removes agents from an open picker when they become subagent-only or hidden", async () => {
  const app = harness(async () => ({ data: [
    { ...myAgent, mode: "subagent" }, { id: "hidden", mode: "all", hidden: true },
  ] }))
  app.state.agents = [myAgent]
  app.state.agentDirectory = "/project/logVault"
  app.$("#agent-menu").hidden = false
  app.run("renderAgentMenu()")
  assert.match(app.$("#agent-menu").innerHTML, /MyAgent/)
  app.run("handleEvent({ type: 'agent.updated', data: {} })")
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(app.$("#agent-menu").innerHTML, "")
  assert.deepEqual(plain(app.state.agents), [])
})

test("selection posts the exact backend ID and displays its backend name", async () => {
  const calls = []
  const app = harness(async (url, options) => { calls.push({ url, options }); return {} })
  app.state.sessions[0].agent = "build"
  app.state.agents = [{ ...myAgent, name: "My Agent (Local)" }]
  await app.run('selectAgent("MyAgent")')
  assert.equal(calls[0].url, "/api/session/session-a/agent")
  assert.deepEqual(JSON.parse(calls[0].options.body), { agent: "MyAgent" })
  assert.equal(app.state.sessions[0].agent, "MyAgent")
  assert.equal(app.$("#agent-pill").textContent, "My Agent (Local)")
  assert.equal(app.toasts[0], "Agent: My Agent (Local)")
})
