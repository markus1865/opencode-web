import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import { effortLabel, effortOptions, escapeHtml } from "../public/lib.js"

const part = (name) => fs.readFileSync(new URL(`../public/js/parts/${name}`, import.meta.url), "utf8")

function harness({ model = { providerID: "github-copilot", id: "gpt-6.1-sol", variant: "high" }, variants = ["low", "medium", "high", "xhigh", "max"] } = {}) {
  const nodes = new Map()
  const listeners = []
  const notices = []
  const document = { activeElement: null, addEventListener: (type, handler) => listeners.push(handler) }
  const $ = (selector) => {
    if (!nodes.has(selector)) nodes.set(selector, {
      hidden: true, buttons: [],
      contains(node) { return this.buttons.includes(node) },
      focus() { document.activeElement = this },
      querySelector(selector) { return selector === ".current" ? this.buttons.find((button) => button.current) : this.buttons[0] },
      set innerHTML(html) {
        this.buttons = [...html.matchAll(/class="([^"]*)" data-effort="([^"]*)"/g)].map((match) => ({
          current: match[1].includes("current"), dataset: { effort: match[2] },
          focus() { document.activeElement = this },
        }))
      },
    })
    return nodes.get(selector)
  }
  const state = {
    currentId: "session", sessions: [{ id: "session", model }], messages: [], models: new Map(),
    modelList: [{ providerID: "github-copilot", id: "gpt-6.1-sol", variants: variants.map((id) => ({ id })) }],
  }
  const context = vm.createContext({
    $, document, state, effortLabel, effortOptions, esc: escapeHtml, TABS_LIMIT: 9,
    toast: (message) => notices.push(message), closeModelMenu() {}, closeAgentMenu() {},
    api() { throw new Error("Opening the effort picker must not change the session") },
  })
  const head = part("01-head.js")
  const models = part("09-models.js")
  const wiring = part("14-wiring.js")
  const start = wiring.indexOf('  document.addEventListener("keydown", (event) => {\n    const mod')
  const end = wiring.indexOf('\n\n  $("#timeline").addEventListener', start)
  assert.ok(start >= 0 && end > start)
  vm.runInContext(`${head.slice(head.indexOf("function modelName("), head.indexOf("function baseName("))}\n${models.slice(models.indexOf("function renderEffortMenu("), models.indexOf("/* ---------------------------------- agents"))}\n${wiring.slice(start, end)}`, context)
  return {
    $, document, state, notices,
    shortcut(extra = {}) {
      const event = { key: "e", code: "KeyE", altKey: true, shiftKey: false, ctrlKey: false, metaKey: false, isComposing: false, prevented: false, preventDefault() { this.prevented = true }, ...extra }
      for (const handler of listeners) handler(event)
      return event
    },
  }
}

test("Alt+E resolves real model metadata and opens on the session's selected effort", () => {
  const app = harness()
  assert.equal(app.shortcut().prevented, true)
  assert.equal(app.$("#effort-menu").hidden, false)
  assert.equal(app.document.activeElement.dataset.effort, "high")
  assert.deepEqual(app.$("#effort-menu").buttons.map((button) => button.dataset.effort), ["default", "low", "medium", "high", "xhigh", "max"])
  assert.deepEqual(app.notices, [])
})

for (const key of ["E", "Dead", "€", "é"]) {
  test(`physical Alt+E opens when the keyboard reports ${key}`, () => {
    const app = harness()
    assert.equal(app.shortcut({ key }).prevented, true)
    assert.equal(app.$("#effort-menu").hidden, false)
  })
}

test("Alt+Shift+E offers a browser-menu alternative", () => {
  const app = harness()
  assert.equal(app.shortcut({ key: "E", shiftKey: true }).prevented, true)
  assert.equal(app.$("#effort-menu").hidden, false)
  assert.match(part("07-prompt-menu.js"), /combo: "Alt Shift E"/)
})

for (const modifiers of [{ altKey: false }, { ctrlKey: true }, { metaKey: true }, { isComposing: true }]) {
  test(`effort shortcut does not steal text entry: ${JSON.stringify(modifiers)}`, () => {
    const app = harness()
    assert.equal(app.shortcut(modifiers).prevented, false)
    assert.equal(app.$("#effort-menu").hidden, true)
  })
}

test("a model without variants reports why effort is unavailable", () => {
  const app = harness({ variants: [] })
  assert.equal(app.shortcut().prevented, true)
  assert.equal(app.$("#effort-menu").hidden, true)
  assert.deepEqual(app.notices, ["Reasoning effort is unavailable for the current model."])
})

test("missing catalog metadata reports unavailability rather than throwing", () => {
  const app = harness()
  app.state.modelList = []
  app.shortcut()
  assert.deepEqual(app.notices, ["Reasoning effort is unavailable for the current model."])
})

test("a missing current model or session produces an informative no-op", () => {
  const app = harness({ model: null })
  app.shortcut()
  assert.deepEqual(app.notices, ["Select a model before choosing reasoning effort."])
  app.state.currentId = null
  app.shortcut()
  assert.equal(app.notices[1], "Open a session before choosing reasoning effort.")
  assert.equal(app.$("#effort-menu").hidden, true)
})
