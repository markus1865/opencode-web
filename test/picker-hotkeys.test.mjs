import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import { fileURLToPath } from "node:url"
import { composeApp, composeIndex } from "../compose.mjs"
import { escapeHtml, effortLabel, effortOptions } from "../public/lib.js"

const publicDir = fileURLToPath(new URL("../public", import.meta.url))
const part = (name) => fs.readFileSync(new URL(`../public/js/parts/${name}`, import.meta.url), "utf8")

function pickerHarness() {
  const nodes = new Map()
  const listeners = {}
  const document = {
    activeElement: null,
    addEventListener(type, callback) { (listeners[type] ||= []).push(callback) },
  }
  const $ = (selector) => {
    if (!nodes.has(selector)) nodes.set(selector, {
      hidden: true, value: "", buttons: [], listeners: {},
      addEventListener(type, callback) { this.listeners[type] = callback },
      focus() { document.activeElement = this },
      contains(node) { return node === this || this.buttons.includes(node) },
      querySelector(selector) { return selector === ".current" ? this.buttons.find((button) => button.current) : this.buttons[0] },
      querySelectorAll() { return this.buttons },
      set innerHTML(html) {
        this.html = html
        this.buttons = [...html.matchAll(/<button class="([^"]*)" data-(agent|effort)="([^"]*)"/g)].map((match) => ({
          current: match[1].includes("current"),
          dataset: { [match[2]]: match[3] },
          focus() { document.activeElement = this },
          closest: (selector) => selector === "[hidden]" ? (this.hidden ? this : null) : null,
          click: () => this.listeners.click({ target: { closest: () => ({ dataset: { [match[2]]: match[3] } }) } }),
        }))
      },
    })
    return nodes.get(selector)
  }
  const state = {
    currentId: "session-1",
    sessions: [{ id: "session-1", agent: "plan", model: { providerID: "provider", id: "model", variant: "medium" } }],
    messages: [],
    agents: [{ id: "build", name: "Build" }, { id: "plan", name: "Plan" }],
    modelList: [{ providerID: "provider", id: "model", variants: [{ id: "low" }, { id: "medium" }, { id: "high" }] }],
  }
  const calls = []
  const context = vm.createContext({
    $, document, state, esc: escapeHtml, effortLabel, effortOptions, TABS_LIMIT: 9,
    currentSession: () => state.sessions.find((session) => session.id === state.currentId),
    currentModel: () => state.sessions.find((session) => session.id === state.currentId)?.model,
    modelVariants: () => state.modelList[0].variants,
    titleCase: (value) => value,
    api: async (url, options) => { calls.push({ url, body: JSON.parse(options.body) }) },
    rememberModel() {}, updateHeader() {}, toast() {}, loadAgents() {},
    loadModels() {}, updateStatus() {},
  })
  const head = part("01-head.js")
  const wiring = part("14-wiring.js")
  const menuStart = wiring.indexOf('  $("#effort-pill").addEventListener')
  const menuEnd = wiring.indexOf('  $("#changes-pill").addEventListener', menuStart)
  const shortcutStart = wiring.indexOf('  document.addEventListener("keydown", (event) => {\n    const mod')
  const shortcutEnd = wiring.indexOf('\n\n  $("#timeline").addEventListener', shortcutStart)
  assert.ok(menuStart >= 0 && menuEnd > menuStart && shortcutStart >= 0 && shortcutEnd > shortcutStart)
  vm.runInContext(`${head.slice(head.indexOf("function menuButtons("))}\n${part("09-models.js")}\n${wiring.slice(menuStart, menuEnd)}\n${wiring.slice(shortcutStart, shortcutEnd)}`, context)
  const event = (key, extra = {}) => ({
    key, altKey: false, shiftKey: false, ctrlKey: false, metaKey: false,
    prevented: false, stopped: false,
    preventDefault() { this.prevented = true }, stopPropagation() { this.stopped = true }, ...extra,
  })
  return {
    $, state, calls, document,
    run: (code) => vm.runInContext(code, context),
    shortcut(key, modifiers = { altKey: true }) {
      const e = event(key, modifiers)
      for (const callback of listeners.keydown) callback(e)
      return e
    },
    menuKey(kind, key) {
      const menu = $(`#${kind}-menu`)
      const e = event(key, { currentTarget: menu })
      menu.listeners.keydown(e)
      return e
    },
  }
}

for (const [kind, key, selected, target] of [["agent", "a", "plan", "build"], ["effort", "e", "medium", "high"]]) {
  test(`Alt+${key.toUpperCase()} opens the ${kind} picker on the current choice without cycling`, () => {
    const app = pickerHarness()
    app.$("#input").focus()
    assert.equal(app.shortcut(key).prevented, true)
    assert.equal(app.$(`#${kind}-menu`).hidden, false)
    assert.equal(app.document.activeElement.dataset[kind], selected)
    assert.equal(app.calls.length, 0)
    app.menuKey(kind, "ArrowDown")
    assert.equal(app.document.activeElement.dataset[kind], target)
    app.shortcut(key)
    assert.equal(app.$(`#${kind}-menu`).hidden, false)
    assert.equal(app.document.activeElement.dataset[kind], selected)
    assert.equal(app.calls.length, 0)
  })

  test(`${kind} picker navigates, confirms with Enter, and restores focus to its pill`, async () => {
    const app = pickerHarness()
    app.shortcut(key)
    const buttons = app.$(`#${kind}-menu`).buttons
    for (const [key, index] of [["Home", 0], ["ArrowUp", buttons.length - 1], ["ArrowDown", 0], ["End", buttons.length - 1]]) {
      assert.equal(app.menuKey(kind, key).prevented, true)
      assert.equal(app.document.activeElement, buttons[index])
    }
    if (kind === "agent") app.menuKey(kind, "Home")
    app.menuKey(kind, "Enter")
    await new Promise(setImmediate)
    assert.equal(app.calls.length, 1)
    assert.equal(app.calls[0].url, `/api/session/session-1/${kind === "agent" ? "agent" : "model"}`)
    assert.equal(kind === "agent" ? app.calls[0].body.agent : app.calls[0].body.model.variant, target)
    assert.equal(kind === "agent" ? app.state.sessions[0].agent : app.state.sessions[0].model.variant, target)
    assert.equal(app.$(`#${kind}-menu`).hidden, true)
    assert.equal(app.document.activeElement, app.$(`#${kind}-pill`))
  })

  test(`${kind} picker Escape cancels and Enter on the current choice makes no request`, () => {
    const app = pickerHarness()
    app.shortcut(key)
    app.menuKey(kind, "ArrowDown")
    const escape = app.menuKey(kind, "Escape")
    assert.equal(escape.prevented, true)
    assert.equal(escape.stopped, true)
    assert.equal(app.$(`#${kind}-menu`).hidden, true)
    assert.equal(app.document.activeElement, app.$(`#${kind}-pill`))
    assert.equal(app.calls.length, 0)
    app.shortcut(key)
    app.menuKey(kind, "Enter")
    assert.equal(app.calls.length, 0)
    assert.equal(app.$(`#${kind}-menu`).hidden, true)
    assert.equal(app.document.activeElement, app.$(`#${kind}-pill`))
  })
}

test("picker shortcuts require Alt and an active session; unsupported effort does not open", () => {
  const app = pickerHarness()
  for (const key of ["a", "e"]) assert.equal(app.shortcut(key, {}).prevented, false)
  app.state.currentId = null
  for (const key of ["a", "e"]) app.shortcut(key)
  assert.equal(app.$("#agent-menu").hidden, true)
  assert.equal(app.$("#effort-menu").hidden, true)
  app.state.currentId = "session-1"
  app.state.modelList[0].variants = []
  app.shortcut("e")
  assert.equal(app.$("#effort-menu").hidden, true)
  assert.equal(app.calls.length, 0)
})

test("pickers focus the first option if the current choice is absent and close competing menus", () => {
  const app = pickerHarness()
  app.state.sessions[0].agent = "removed"
  app.state.sessions[0].model.variant = "removed"
  app.$("#model-menu").hidden = false
  app.shortcut("a")
  assert.equal(app.$("#model-menu").hidden, true)
  assert.equal(app.document.activeElement.dataset.agent, "build")
  app.shortcut("e")
  assert.equal(app.$("#agent-menu").hidden, true)
  assert.equal(app.document.activeElement, app.$("#effort-menu").buttons[0])
  app.shortcut("a")
  assert.equal(app.$("#effort-menu").hidden, true)
  app.run("openModelMenu()")
  assert.equal(app.$("#agent-menu").hidden, true)
  assert.equal(app.document.activeElement, app.$("#model-search"))
})

test("picker shortcuts are discoverable in help, pill titles, and the README", () => {
  const app = composeApp(publicDir)
  const html = composeIndex(publicDir)
  assert.match(app, /combo: "Alt A", action: "Open the agent picker"/)
  assert.match(app, /combo: "Alt E", action: "Open the effort picker"/)
  assert.match(app, /combo: "Alt M", action: "Select the model"/)
  assert.doesNotMatch(app, /combo: "Ctrl M", action: "Select the model"/)
  assert.match(app, /effort.title = "Select reasoning effort \(Alt\+E\)"/)
  assert.match(html, /id="agent-pill"[^>]*title="Select agent \(Alt\+A\)"/)
  assert.match(html, /id="effort-pill"[^>]*title="Select reasoning effort \(Alt\+E\)"/)
  assert.doesNotMatch(app + html, /Cycle the (agent|effort)|Alt\+A cycles/)
  const readme = fs.readFileSync(new URL("../README.md", import.meta.url), "utf8")
  assert.match(readme, /Alt\+A.*Alt\+E/)
  assert.match(readme, /shortcuts open the picker without changing the current choice/)
})
