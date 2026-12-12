import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import { escapeHtml } from "../public/lib.js"
import { backendHelpers } from "./backend-helpers.mjs"

const part = fs.readFileSync(new URL("../public/js/parts/14e-backends.js", import.meta.url), "utf8")
const withoutWiring = part.slice(0, part.indexOf('$("#backend-switch").addEventListener'))
const source = backendHelpers.replace("function renderBackend() {}\nfunction loadBackends() {}\n", "") + withoutWiring
const plain = (value) => JSON.parse(JSON.stringify(value))

function harness({ backends, currentId = null, backend = "opencode", backendEnabled = {} } = {}) {
  const nodes = new Map()
  const make = () => {
    const node = {
      hidden: true, textContent: "", title: "", innerHTML: "", attrs: {}, classes: new Set(), children: [],
      classList: { toggle: (name, on) => (on ? node.classes.add(name) : node.classes.delete(name)) },
      setAttribute: (name, value) => (node.attrs[name] = value),
      querySelectorAll: () => node.children,
      querySelector: () => null,
      contains: () => false,
    }
    return node
  }
  const $ = (selector) => {
    if (!nodes.has(selector)) nodes.set(selector, make())
    return nodes.get(selector)
  }
  const switchButtons = ["opencode", "copilot"].map((id) => ({ dataset: { backend: id }, ...make() }))
  switchButtons.forEach((button) => (button.dataset = { backend: button.dataset.backend }))
  $("#backend-switch").children = switchButtons
  const store = new Map()
  const toasts = []
  const calls = []
  const state = {
    currentId,
    backend,
    backendEnabled,
    opencode: { available: true },
    copilot: { available: false, connected: false },
    modelList: [
      { providerID: "anthropic", id: "claude" },
      { providerID: "copilot-cli", id: "fast" },
    ],
  }
  const context = vm.createContext({
    state, $, esc: escapeHtml, document: { activeElement: null },
    localStorage: { setItem: (k, v) => store.set(k, v), getItem: (k) => store.get(k) ?? null },
    api: async (url) => {
      calls.push(url)
      if (backends instanceof Error) throw backends
      return backends
    },
    toast: (message) => toasts.push(message),
    COPILOT_PERMISSION_MODES: ["ask", "reads", "edits", "all"], renderCopilotPermission() {}, closeCopilotPermissionMenu() {},
    renderSessions() { calls.push("renderSessions") }, updateHeader() { calls.push("updateHeader") },
  })
  vm.runInContext(source, context)
  return { state, $, store, toasts, calls, switchButtons, run: (code) => vm.runInContext(code, context) }
}

test("sessions and models belong to a backend by their prefix and provider", () => {
  const app = harness()
  assert.equal(app.run('sessionBackend("cop_1")'), "copilot")
  assert.equal(app.run('sessionBackend("ses_1")'), "opencode")
  assert.equal(app.run('modelBackend({ providerID: "copilot-cli" })'), "copilot")
  assert.equal(app.run('modelBackend({ providerID: "anthropic" })'), "opencode")
})

test("the open session decides the backend, and models follow it", () => {
  const app = harness({ backend: "copilot" })
  assert.equal(app.run("activeBackend()"), "opencode", "OpenCode only while Copilot is unavailable")
  app.state.copilot.available = true
  assert.equal(app.run("activeBackend()"), "copilot", "no session uses the choice for new sessions")
  assert.deepEqual(plain(app.run("backendModels()")).map((m) => m.id), ["fast"])
  app.state.currentId = "ses_1"
  assert.equal(app.run("activeBackend()"), "opencode")
  assert.deepEqual(plain(app.run("backendModels()")).map((m) => m.id), ["claude"])
  app.state.currentId = "cop_1"
  assert.equal(app.run("activeBackend()"), "copilot")
})

test("a restored Copilot session counts as Copilot before the backend check answers", () => {
  const app = harness({ currentId: "cop_1" })
  assert.equal(app.state.copilot.available, false)
  assert.equal(app.run("activeBackend()"), "copilot")
  assert.deepEqual(plain(app.run("backendModels()")).map((m) => m.id), ["fast"])
})

test("loadBackends shows the switch only when both backends are available", async () => {
  const app = harness({ backends: { opencode: { available: true }, copilot: { available: true, connected: true } } })
  await app.run("loadBackends()")
  assert.equal(app.$("#backend-switch").hidden, false)
  assert.equal(app.$("#backend-label").hidden, false)
  assert.equal(app.$("#backend-pill").hidden, false)
  assert.equal(app.$("#conn-copilot").hidden, false)
  assert.ok(app.$("#conn-copilot").classes.has("on"))
  assert.equal(app.$("#new-session").textContent, "+ new session (OpenCode)")
  assert.deepEqual(app.calls.slice(-2), ["renderSessions", "updateHeader"])
})

test("a Copilot-only setup hides the backend choice and uses Copilot", async () => {
  const app = harness({
    backends: { opencode: { available: false }, copilot: { available: true, connected: true } },
  })
  await app.run("loadBackends()")
  assert.equal(app.run("usableBackend()"), "copilot")
  assert.equal(app.run("activeBackend()"), "copilot")
  assert.equal(app.$("#backend-switch").hidden, true)
  assert.equal(app.$("#backend-label").hidden, true)
  assert.equal(app.$("#backend-pill").hidden, true)
  assert.equal(app.$("#new-session").textContent, "+ new session")
  assert.equal(app.$("#conn-copilot").hidden, false)
  assert.deepEqual(app.store.get("ocweb.backend"), undefined)
})

test("an unavailable or failing backend check uses OpenCode for new sessions", async () => {
  for (const backends of [{ copilot: { available: false } }, new Error("404")]) {
    const app = harness({ backends, backend: "copilot" })
    await app.run("loadBackends()")
    assert.equal(app.run("usableBackend()"), "opencode")
    assert.equal(app.run("activeBackend()"), "opencode")
    assert.equal(app.$("#backend-switch").hidden, true)
    assert.equal(app.$("#backend-pill").hidden, true)
    assert.equal(app.$("#new-session").textContent, "+ new session")
  }
})

test("choosing a backend is remembered and relabels the new session button and pill", async () => {
  const app = harness({ backends: { copilot: { available: true, connected: false } } })
  await app.run("loadBackends()")
  app.run('setBackend("copilot")')
  assert.equal(app.state.backend, "copilot")
  assert.equal(app.store.get("ocweb.backend"), "copilot")
  assert.equal(app.$("#new-session").textContent, "+ new session (Copilot CLI)")
  assert.match(app.$("#backend-pill").textContent, /Copilot CLI/)
  assert.ok(app.$("#backend-pill").classes.has("copilot"))
  assert.deepEqual(app.switchButtons.map((b) => b.attrs["aria-pressed"]), ["false", "true"])
  assert.deepEqual(app.toasts, ["New sessions use Copilot CLI"])
  app.run('setBackend("nonsense")')
  assert.equal(app.state.backend, "copilot")
})

test("disabled backends cannot be selected, even if available", async () => {
  for (const disabled of ["opencode", "copilot"]) {
    const enabled = disabled === "opencode" ? "copilot" : "opencode"
    const app = harness({
      backend: disabled,
      backendEnabled: { [disabled]: false },
      backends: { opencode: { available: true }, copilot: { available: true, connected: true } },
    })
    await app.run("loadBackends()")
    assert.equal(app.run("usableBackend()"), enabled)
    assert.equal(app.run("backendChoice()"), false)
    assert.equal(app.$("#backend-switch").hidden, true)
    assert.equal(app.$("#conn-copilot").hidden, disabled === "copilot")
    app.run(`setBackend("${disabled}")`)
    assert.equal(app.store.size, 0)
  }
})

test("no enabled and available backend cannot create sessions", async () => {
  const app = harness({ backendEnabled: { opencode: false }, backends: { opencode: { available: true }, copilot: { available: false } } })
  await app.run("loadBackends()")
  assert.equal(app.run("usableBackend()"), null)
})

test("setBackend does nothing while Copilot is unavailable", () => {
  const app = harness()
  app.run('setBackend("copilot")')
  assert.equal(app.state.backend, "opencode")
  assert.equal(app.store.size, 0)
})

test("the backend menu lists both backends and marks the current one", () => {
  const app = harness({ backend: "copilot" })
  app.run("renderBackendMenu()")
  const html = app.$("#backend-menu").innerHTML
  assert.match(html, /data-backend="opencode"/)
  assert.match(html, /data-backend="copilot"/)
  assert.equal((html.match(/current/g) || []).length, 1)
  assert.match(html, /current[^]*data-backend="copilot"[^]*✓|data-backend="copilot"[^]*✓/)
})
