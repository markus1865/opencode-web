import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"

const part = (name) => fs.readFileSync(new URL(`../public/js/parts/${name}`, import.meta.url), "utf8")

function overlayHarness({ visible = new Set(), narrow = false, sidebarOpen = false } = {}) {
  const calls = []
  const nodes = new Map()
  const node = (selector) => {
    if (!nodes.has(selector)) {
      nodes.set(selector, {
        hidden: !visible.has(selector),
        classList: { contains: (name) => selector === "#sidebar" && name === "open" && sidebarOpen },
        focus() {},
      })
    }
    return nodes.get(selector)
  }
  const close = (name, selector) => () => {
    calls.push(name)
    if (selector) node(selector).hidden = true
  }
  const context = vm.createContext({
    $: node,
    document: { addEventListener() {} },
    window: { innerWidth: narrow ? 600 : 1200 },
    dirEditing: false,
    closeSessionDialog: close("dialog", "#session-dialog"),
    closePalette: close("palette", "#palette-wrap"),
    closeKeys: close("keys", "#keys-wrap"),
    closeSkills: close("skills", "#skills-wrap"),
    closeStash: close("stash", "#stash-wrap"),
    closeBtw: close("btw", "#btw-wrap"),
    closeDiff: close("diff", "#diff-wrap"),
    closeSettings: close("settings", "#settings-wrap"),
    closeSessionMenu: close("session-menu", "#session-menu"),
    closeModelMenu: close("model", "#model-menu"),
    closeEffortMenu: close("effort", "#effort-menu"),
    closeAgentMenu: close("agent", "#agent-menu"),
    closePromptMenu: close("prompt", "#prompt-menu"),
    focusPrompt: close("focus-prompt"),
    stopDirEdit: close("dir"),
    setSidebar: (open) => calls.push(["sidebar", open]),
  })
  const wiring = part("14-wiring.js")
  const start = wiring.indexOf("function closeTopOverlay()")
  const end = wiring.indexOf("\nfunction wire()", start)
  assert.ok(start >= 0 && end > start, "closeTopOverlay exists")
  vm.runInContext(wiring.slice(start, end), context)
  return { calls, nodes, closeTop: context.closeTopOverlay }
}

test("Escape closes the dialog before any other overlay", () => {
  const app = overlayHarness({ visible: new Set(["#session-dialog", "#diff-wrap"]) })
  assert.equal(app.closeTop(), true)
  assert.deepEqual(app.calls, ["dialog"])
})

test("Escape closes one overlay at a time", () => {
  const app = overlayHarness({ visible: new Set(["#diff-wrap", "#session-menu"]) })
  assert.equal(app.closeTop(), true)
  assert.deepEqual(app.calls, ["diff"])
})

test("Escape closes the settings", () => {
  const app = overlayHarness({ visible: new Set(["#settings-wrap"]) })
  assert.equal(app.closeTop(), true)
  assert.deepEqual(app.calls, ["settings"])
})

for (const [selector, name] of [
  ["#palette-wrap", "palette"], ["#skills-wrap", "skills"], ["#stash-wrap", "stash"],
  ["#model-menu", "model"], ["#effort-menu", "effort"], ["#agent-menu", "agent"],
]) {
  test(`Escape closes ${name} and focuses the prompt`, () => {
    const app = overlayHarness({ visible: new Set([selector]) })
    assert.equal(app.closeTop(), true)
    assert.deepEqual(app.calls, [name, "focus-prompt"])
  })
}

test("Escape closes the mobile sidebar only when it is open", () => {
  const app = overlayHarness({ narrow: true, sidebarOpen: true })
  assert.equal(app.closeTop(), true)
  assert.deepEqual(app.calls, [["sidebar", false]])
})

test("Escape does nothing when no overlay is open", () => {
  const app = overlayHarness()
  assert.equal(app.closeTop(), false)
  assert.deepEqual(app.calls, [])
})

class FakeElement {}

function makeFakeElement(document) {
  const element = new FakeElement()
  Object.assign(element, {
    hidden: false,
    disabled: false,
    value: "",
    textContent: "",
    placeholder: "",
    isConnected: true,
    offsetParent: {},
    focused: false,
    selected: false,
    classList: { add() {}, remove() {} },
    focus() {
      document.activeElement = element
      element.focused = true
    },
    select() {
      element.selected = true
    },
    contains() {
      return false
    },
    querySelectorAll() {
      return []
    },
  })
  return element
}

function dialogHarness() {
  const nodes = new Map()
  const document = { activeElement: null }
  const node = (selector) => {
    if (!nodes.has(selector)) {
      const element = makeFakeElement(document)
      element.tagName = selector === "#dialog-input" ? "INPUT" : "BUTTON"
      nodes.set(selector, element)
    }
    return nodes.get(selector)
  }
  const context = vm.createContext({
    $: node,
    document,
    HTMLElement: FakeElement,
    state: { sessions: [{ id: "s1", title: "One" }, { id: "s2", title: "Two" }] },
    currentSession: () => ({ projectID: "p1", location: { directory: "/current" } }),
    olderSessionIDs: () => ["s1", "s2"],
    stopDirEdit() {},
    toast() {},
  })
  const actions = ["#dialog-cancel", "#dialog-confirm"]
  node("#session-dialog").querySelectorAll = (selector) =>
    selector === "button, input, select, textarea" ? actions.map(node) : []
  const session = part("11-session-actions.js")
  const start = session.indexOf("let sessionMenuTarget")
  const end = session.indexOf("async function applySessionDialog")
  assert.ok(start >= 0 && end > start, "dialog code exists")
  vm.runInContext(session.slice(start, end), context)
  return {
    document,
    node,
    openSessionDialog: context.openSessionDialog,
    openArchiveOlderDialog: context.openArchiveOlderDialog,
    openRemoveWorktreeDialog: context.openRemoveWorktreeDialog,
    closeSessionDialog: context.closeSessionDialog,
    handleDialogKeys: context.handleDialogKeys,
  }
}

function keyEvent(key, extra = {}) {
  return {
    key,
    shiftKey: false,
    prevented: false,
    stopped: false,
    preventDefault() {
      this.prevented = true
    },
    stopPropagation() {
      this.stopped = true
    },
    ...extra,
  }
}

test("the delete dialog focuses the cancel button", () => {
  const app = dialogHarness()
  app.openSessionDialog("delete", "s1")
  assert.equal(app.node("#session-dialog").hidden, false)
  assert.equal(app.node("#dialog-cancel").focused, true)
})

test("the rename dialog keeps the focus on the input", () => {
  const app = dialogHarness()
  app.openSessionDialog("rename", "s1")
  assert.equal(app.node("#dialog-input").focused, true)
  assert.equal(app.node("#dialog-input").selected, true)
})

test("the remove worktree dialog focuses the cancel button", () => {
  const app = dialogHarness()
  app.openRemoveWorktreeDialog("/worktree")
  assert.equal(app.node("#dialog-cancel").focused, true)
})

test("the archive older dialog focuses the cancel button", () => {
  const app = dialogHarness()
  app.openArchiveOlderDialog()
  assert.equal(app.node("#session-dialog").hidden, false)
  assert.equal(app.node("#dialog-cancel").focused, true)
})

test("arrow keys move the dialog selection between the buttons", () => {
  const app = dialogHarness()
  app.openArchiveOlderDialog()
  const cancel = app.node("#dialog-cancel")
  const confirm = app.node("#dialog-confirm")

  for (const [key, expected] of [
    ["ArrowRight", confirm],
    ["ArrowDown", cancel],
    ["ArrowUp", confirm],
    ["ArrowLeft", cancel],
  ]) {
    const event = keyEvent(key)
    app.handleDialogKeys(event)
    assert.equal(event.prevented, true, `${key} is handled`)
    assert.equal(app.document.activeElement, expected, `${key} selects the button`)
  }
})

test("arrow keys keep working inside the rename input", () => {
  const app = dialogHarness()
  app.openSessionDialog("rename", "s1")
  const event = keyEvent("ArrowRight")
  app.handleDialogKeys(event)
  assert.equal(event.prevented, false)
  assert.equal(app.document.activeElement, app.node("#dialog-input"))
})

test("closing a dialog returns focus to the opener", () => {
  const app = dialogHarness()
  const opener = app.node("#input")
  app.document.activeElement = opener
  app.openSessionDialog("delete", "s1")
  app.closeSessionDialog()
  assert.equal(opener.focused, true)
  assert.equal(app.document.activeElement, opener)
})

test("Tab and Shift+Tab stay inside the dialog", () => {
  const app = dialogHarness()
  app.openSessionDialog("delete", "s1")

  app.document.activeElement = app.node("#dialog-confirm")
  const forward = keyEvent("Tab")
  app.handleDialogKeys(forward)
  assert.equal(forward.prevented, true)
  assert.equal(app.node("#dialog-cancel").focused, true)

  app.document.activeElement = app.node("#dialog-cancel")
  const back = keyEvent("Tab", { shiftKey: true })
  app.handleDialogKeys(back)
  assert.equal(back.prevented, true)
  assert.equal(app.node("#dialog-confirm").focused, true)
})

test("Escape closes the dialog and stops the document handler", () => {
  const app = dialogHarness()
  const opener = app.node("#input")
  app.document.activeElement = opener
  app.openSessionDialog("delete", "s1")
  const event = keyEvent("Escape")
  app.handleDialogKeys(event)
  assert.equal(event.prevented, true)
  assert.equal(event.stopped, true)
  assert.equal(app.node("#session-dialog").hidden, true)
  assert.equal(opener.focused, true)
})
