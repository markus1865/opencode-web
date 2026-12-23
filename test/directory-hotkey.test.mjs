import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import { fileURLToPath } from "node:url"
import { composeApp, composeIndex } from "../compose.mjs"

const publicDir = fileURLToPath(new URL("../public", import.meta.url))

function directoryShortcutHarness() {
  const elements = Object.fromEntries(
    ["#dir-input", "#session-dir", "#dir-menu", "#dir-list", "#dir-label"].map((selector) => [
      selector,
      { hidden: true, value: "", focus() { this.focused = true }, select() { this.selected = true } },
    ]),
  )
  elements["#session-dir"].hidden = false
  let handler
  let loads = 0
  let deletes = 0
  const state = {
    currentId: "session-1",
    sessions: [{ id: "session-1", location: { directory: "/project" } }],
    recentDirs: [],
  }
  const context = vm.createContext({
    state,
    TABS_LIMIT: 9,
    $: (selector) => elements[selector],
    document: { addEventListener: (_type, callback) => { handler = callback } },
    renderWorktrees() {},
    focusPrompt() { elements["#input"].focus() },
    loadWorktrees() { loads++ },
    openSessionDialog() { deletes++ },
  })
  elements["#input"] = { focus() { this.focused = true } }
  const workspace = fs.readFileSync(new URL("../public/js/parts/13-workspace.js", import.meta.url), "utf8")
  const wiring = fs.readFileSync(new URL("../public/js/parts/14-wiring.js", import.meta.url), "utf8")
  const start = wiring.indexOf('  document.addEventListener("keydown", (event) => {\n    const mod')
  const end = wiring.indexOf('\n\n  $("#timeline").addEventListener("click"', start)
  assert.ok(start >= 0 && end > start, "global shortcut handler exists")
  vm.runInContext(`${workspace}\n${wiring.slice(start, end)}`, context)
  return {
    elements,
    state,
    get loads() { return loads },
    get deletes() { return deletes },
    key(key, modifiers = {}) {
      const event = {
        key,
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        prevented: false,
        preventDefault() { this.prevented = true },
        ...modifiers,
      }
      handler(event)
      return event
    },
    escapeInput() {
      vm.runInContext('handleDirInputKeys({ key: "Escape", preventDefault() {}, stopPropagation() {} })', context)
    },
    escapeMenu() {
      vm.runInContext('handleDirMenuKeys({ key: "Escape", preventDefault() {}, stopPropagation() {} })', context)
    },
  }
}

test("Alt+Shift+O opens and focuses the directory menu without losing an unfinished edit", () => {
  const app = directoryShortcutHarness()
  const event = app.key("O", { altKey: true, shiftKey: true })
  assert.equal(event.prevented, true)
  assert.equal(app.elements["#dir-input"].value, "/project")
  assert.equal(app.elements["#dir-input"].hidden, false)
  assert.equal(app.elements["#dir-input"].focused, true)
  assert.equal(app.elements["#dir-input"].selected, true)
  assert.equal(app.elements["#dir-menu"].hidden, false)
  assert.equal(app.elements["#session-dir"].hidden, true)
  assert.equal(app.loads, 1)

  app.elements["#dir-input"].value = "/unfinished"
  app.key("O", { altKey: true, shiftKey: true })
  assert.equal(app.elements["#dir-input"].value, "/unfinished")
  assert.equal(app.loads, 1)
  app.escapeInput()
  assert.equal(app.elements["#dir-menu"].hidden, true)
  assert.equal(app.elements["#input"].focused, true)
})

test("Escape from a directory menu item closes the picker and focuses the prompt", () => {
  const app = directoryShortcutHarness()
  app.key("O", { altKey: true, shiftKey: true })
  app.escapeMenu()
  assert.equal(app.elements["#dir-menu"].hidden, true)
  assert.equal(app.elements["#input"].focused, true)
})

test("directory shortcut requires its modifiers and an active session", () => {
  const app = directoryShortcutHarness()
  assert.equal(app.key("o", { altKey: true }).prevented, false)
  assert.equal(app.key("O", { altKey: true, shiftKey: true, ctrlKey: true }).prevented, false)
  assert.equal(app.elements["#dir-menu"].hidden, true)
  app.key("D", { altKey: true, shiftKey: true })
  assert.equal(app.deletes, 1)
  app.state.currentId = null
  app.key("O", { altKey: true, shiftKey: true })
  assert.equal(app.elements["#dir-menu"].hidden, true)
  assert.equal(app.loads, 0)
})

test("directory shortcut is discoverable in the shortcut list and control title", () => {
  assert.match(composeApp(publicDir), /combo: "Alt Shift O", action: "Open the working directory picker"/)
  assert.match(composeIndex(publicDir), /id="session-dir" title="[^"]*Alt\+Shift\+O/)
})
