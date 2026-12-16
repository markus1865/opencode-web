import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import { backendHelpers } from "./backend-helpers.mjs"

const part = (name) => fs.readFileSync(new URL(`../public/js/parts/${name}`, import.meta.url), "utf8")

function harness(tabsLimit = 9) {
  const calls = []
  const focuses = []
  const listeners = []
  const dialog = { hidden: true }
  const doc = {
    activeElement: null,
    addEventListener: (type, handler) => type === "keydown" && listeners.push(handler),
  }
  const timeline = {
    focus: (options) => {
      focuses.push(options)
      doc.activeElement = timeline
    },
  }
  const state = { currentId: "session-1", busy: true, tabs: [] }
  const make = (name) => (...args) => calls.push([name, ...args])
  const context = vm.createContext({
    state,
    calls,
    TABS_LIMIT: tabsLimit,
    $: (selector) => (selector === "#session-dialog" ? dialog : selector === "#timeline" ? timeline : undefined),
    document: doc,
    togglePalette: make("palette"),
    startDirEdit: make("dir"),
    toggleKeys: make("keys"),
    openModelMenu: make("model"),
    stopSession: make("stop"),
    toggleSettings: make("settings"),
    sendToBackground: make("background"),
    closeCurrentTab: make("close-tab"),
    toggleSidebar: make("sidebar"),
    focusSessionSearch: make("search"),
    focusSessionList: make("list"),
    focusPrompt: make("prompt"),
    focusChat: () => timeline.focus({ preventScroll: true }),
    createSession: make("new-session"),
    openSessionDialog: make("dialog"),
    archiveCurrentSession: make("archive-current"),
    forkSession: make("fork"),
    compactSession: make("compact"),
    togglePin: make("pin"),
    toggleStash: make("stash"),
    jumpBy: make("jump"),
    redoRevert: make("redo"),
    stageUndo: make("undo"),
    stashPrompt: make("stash-prompt"),
    reopenTab: make("reopen"),
    openEffortMenu: make("effort"),
    openAgentMenu: make("agent"),
    openDiff: make("open-diff"),
    closeDiff: make("close-diff"),
    toggleSkills: make("skills"),
    selectSession: make("select"),
  })
  const wiring = part("14-wiring.js")
  const start = wiring.indexOf('  document.addEventListener("keydown", (event) => {\n    const mod')
  const end = wiring.indexOf('\n\n  $("#timeline").addEventListener("click"', start)
  assert.ok(start >= 0 && end > start, "global shortcut handler exists")
  vm.runInContext(backendHelpers + wiring.slice(start, end), context)
  return {
    calls,
    focuses,
    state,
    dialog,
    document: doc,
    timeline,
    press(key, extra = {}) {
      const event = {
        key,
        code: `Key${key.toUpperCase()}`,
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        isComposing: false,
        prevented: false,
        preventDefault() {
          this.prevented = true
        },
        ...extra,
      }
      for (const handler of listeners) handler(event)
      return event
    },
  }
}

test("Ctrl+. stops the active run", () => {
  const app = harness()
  const event = app.press(".", { ctrlKey: true })
  assert.equal(event.prevented, true)
  assert.deepEqual(app.calls, [["stop"]])
})

test("Ctrl+. does not interrupt when no run is active", () => {
  const app = harness()
  app.state.busy = false
  const event = app.press(".", { ctrlKey: true })
  assert.equal(event.prevented, true)
  assert.deepEqual(app.calls, [])
})

test("Ctrl+, opens the settings", () => {
  const app = harness()
  assert.equal(app.press(",", { ctrlKey: true }).prevented, true)
  assert.deepEqual(app.calls, [["settings"]])
})

test("Alt+M opens the model menu", () => {
  const app = harness()
  const event = app.press("m", { altKey: true })
  assert.equal(event.prevented, true)
  assert.deepEqual(app.calls, [["model"]])
})

test("Ctrl+M no longer opens the model menu", () => {
  const app = harness()
  const event = app.press("m", { ctrlKey: true })
  assert.equal(event.prevented, false)
  assert.deepEqual(app.calls, [])
})

test("Alt+M needs an active session", () => {
  const app = harness()
  app.state.currentId = null
  const event = app.press("m", { altKey: true })
  assert.equal(event.prevented, true)
  assert.deepEqual(app.calls, [])
})

test("Alt+M tolerates the Option key and ignores AltGr", () => {
  const app = harness()
  const option = app.press("Dead", { altKey: true, code: "KeyM" })
  assert.equal(option.prevented, true)
  assert.deepEqual(app.calls, [["model"]])

  const altGr = harness()
  const event = altGr.press("m", { altKey: true, ctrlKey: true })
  assert.equal(event.prevented, false)
  assert.deepEqual(altGr.calls, [])
})

test("Alt+Shift+A archives the current session", () => {
  const app = harness()
  const event = app.press("A", { altKey: true, shiftKey: true })
  assert.equal(event.prevented, true)
  assert.deepEqual(app.calls, [["archive-current"]])
})

test("Alt+Shift+F, C, and I act on the current session", () => {
  const app = harness()
  assert.equal(app.press("F", { altKey: true, shiftKey: true }).prevented, true)
  assert.equal(app.press("C", { altKey: true, shiftKey: true }).prevented, true)
  assert.equal(app.press("I", { altKey: true, shiftKey: true }).prevented, true)
  assert.deepEqual(app.calls, [["fork", "session-1"], ["compact", "session-1"], ["pin", "session-1"]])
})

test("Alt+Shift+L toggles the stash list", () => {
  const app = harness()
  assert.equal(app.press("L", { altKey: true, shiftKey: true }).prevented, true)
  assert.deepEqual(app.calls, [["stash"]])
})

test("the first Alt+Up only focuses the chat", () => {
  const app = harness()
  assert.equal(app.press("ArrowUp", { altKey: true }).prevented, true)
  assert.deepEqual(app.calls, [])
  assert.deepEqual(app.focuses, [{ preventScroll: true }])
  assert.equal(app.document.activeElement, app.timeline)
  assert.equal(app.press("ArrowUp", { altKey: true }).prevented, true)
  assert.deepEqual(app.calls, [["jump", -1]])
})

test("the first Alt+Down only focuses the chat", () => {
  const app = harness()
  assert.equal(app.press("ArrowDown", { altKey: true }).prevented, true)
  assert.deepEqual(app.calls, [])
  assert.deepEqual(app.focuses, [{ preventScroll: true }])
  assert.equal(app.document.activeElement, app.timeline)
  assert.equal(app.press("ArrowDown", { altKey: true }).prevented, true)
  assert.deepEqual(app.calls, [["jump", 1]])
})

test("Alt+Up and Alt+Down jump between messages when the chat has focus", () => {
  const app = harness()
  app.document.activeElement = app.timeline
  assert.equal(app.press("ArrowUp", { altKey: true }).prevented, true)
  assert.equal(app.press("ArrowDown", { altKey: true }).prevented, true)
  assert.deepEqual(app.calls, [["jump", -1], ["jump", 1]])
  assert.deepEqual(app.focuses, [])
})

test("Alt+Up and Alt+Down keep Shift for no action", () => {
  const app = harness()
  assert.equal(app.press("ArrowUp", { altKey: true, shiftKey: true }).prevented, false)
  assert.deepEqual(app.calls, [])
  assert.deepEqual(app.focuses, [])
})

test("Alt+1 to Alt+9 switch tabs when more than one tab is allowed", () => {
  const app = harness(4)
  app.state.tabs = ["a", "b", "c"]
  const event = app.press("2", { altKey: true, code: "Digit2" })
  assert.equal(event.prevented, true)
  assert.deepEqual(app.calls, [["select", "b"]])
})

test("Alt+1 to Alt+9 stay disabled when only one tab is allowed", () => {
  const app = harness(1)
  app.state.tabs = ["a", "b"]
  const event = app.press("1", { altKey: true, code: "Digit1" })
  assert.equal(event.prevented, false)
  assert.deepEqual(app.calls, [])
})

test("an open dialog blocks the global shortcuts", () => {
  const app = harness()
  app.dialog.hidden = false
  assert.equal(app.press("N", { altKey: true }).prevented, false)
  assert.deepEqual(app.calls, [])
})

test("the new shortcuts are in the shortcut list and control titles", () => {
  const menu = part("07-prompt-menu.js")
  const main = fs.readFileSync(new URL("../public/partials/main.html", import.meta.url), "utf8")
  const combos = [
    /combo: "Ctrl \.", action: "Stop the current run"/,
    /combo: "Ctrl ,", action: "Open the settings"/,
    /combo: "Alt Shift A", action: "Archive the current session"/,
    /combo: "Alt Shift F", action: "Fork the current session"/,
    /combo: "Alt Shift C", action: "Compact the current session"/,
    /combo: "Alt Shift I", action: "Pin or unpin the current session"/,
    /combo: "Alt Shift L", action: "Show or hide the stash list"/,
    /combo: "Alt Up \/ Alt Down", action: "Focus chat first, then jump between prompts, the chat end, and the prompt"/,
  ]
  for (const combo of combos) assert.match(menu, combo)
  assert.match(main, /id="stop" hidden title="Interrupt \(Ctrl\+\.\)"/)
  assert.match(main, /id="settings-btn" title="Settings \(Ctrl\+,\)"/)
})
