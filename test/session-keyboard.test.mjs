import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"

const wiring = fs.readFileSync(new URL("../public/js/parts/14-wiring.js", import.meta.url), "utf8")
const start = wiring.indexOf("function focusSessionRow(row)")
const end = wiring.indexOf("function closeTopOverlay()")

function keyEvent(key, target) {
  return {
    key,
    target,
    prevented: false,
    stopped: false,
    preventDefault() {
      this.prevented = true
    },
    stopPropagation() {
      this.stopped = true
    },
  }
}

function rowNode(sessionID, document) {
  const row = {
    dataset: { session: sessionID },
    focused: false,
    scrolled: false,
    clicked: 0,
    focus() {
      this.focused = true
      document.activeElement = this
    },
    scrollIntoView() {
      this.scrolled = true
    },
    click() {
      this.clicked += 1
    },
    closest(selector) {
      return selector === "[data-session]" ? this : null
    },
    contains() {
      return false
    },
  }
  return row
}

function harness(options = {}) {
  const document = { activeElement: null }
  const rows = (options.sessions || []).map((id) => rowNode(id, document))
  const search = {
    focused: false,
    value: "",
    focus() {
      this.focused = true
      document.activeElement = this
    },
  }
  const list = {
    focused: false,
    closest() {
      return null
    },
    querySelectorAll(selector) {
      return selector === "[data-session]" ? rows : []
    },
    querySelector() {
      return null
    },
    contains() {
      return false
    },
    focus() {
      this.focused = true
      document.activeElement = this
    },
  }
  const nodes = new Map([
    ["#session-list", list],
    ["#session-search", search],
  ])
  const state = { query: options.query || "", cleared: 0 }
  const context = vm.createContext({
    state,
    document,
    $: (selector) => nodes.get(selector),
    clearSearch() {
      state.cleared += 1
    },
  })
  assert.ok(start >= 0 && end > start, "session keyboard handlers exist")
  vm.runInContext(wiring.slice(start, end), context)
  return {
    context,
    document,
    list,
    rows,
    search,
    state,
    pressList: (key, target = list) => {
      const event = keyEvent(key, target)
      context.handleSessionListKeydown(event)
      return event
    },
    pressSearch: (key) => {
      const event = keyEvent(key, search)
      context.handleSessionSearchKeydown(event)
      return event
    },
  }
}

test("ArrowDown and ArrowUp start at the first and last row", () => {
  const app = harness({ sessions: ["a", "b", "c"] })
  const down = app.pressList("ArrowDown")
  assert.equal(down.prevented, true)
  assert.equal(app.rows[0].focused, true)
  assert.equal(app.rows[0].scrolled, true)
  app.document.activeElement = null
  const up = app.pressList("ArrowUp")
  assert.equal(up.prevented, true)
  assert.equal(app.rows[2].focused, true)
})

test("ArrowDown and ArrowUp move between rows and stop at the edges", () => {
  const app = harness({ sessions: ["a", "b", "c"] })
  app.pressList("ArrowDown", app.rows[1])
  assert.equal(app.rows[2].focused, true)
  app.pressList("ArrowDown", app.rows[2])
  assert.equal(app.rows[2].focused, true)
  app.pressList("ArrowUp", app.rows[0])
  assert.equal(app.rows[0].focused, true)
})

test("ArrowUp from the first search result returns to the search input", () => {
  const app = harness({ sessions: ["a", "b"], query: "b" })
  const event = app.pressList("ArrowUp", app.rows[0])
  assert.equal(event.prevented, true)
  assert.equal(app.search.focused, true)
})

test("ArrowUp from the first row stays there without a search", () => {
  const app = harness({ sessions: ["a", "b"] })
  app.pressList("ArrowUp", app.rows[0])
  assert.equal(app.rows[0].focused, true)
  assert.equal(app.search.focused, false)
})

test("Home and End jump to the first and last row", () => {
  const app = harness({ sessions: ["a", "b", "c"] })
  app.pressList("End")
  assert.equal(app.rows[2].focused, true)
  app.pressList("Home")
  assert.equal(app.rows[0].focused, true)
})

test("the search arrow keys focus the first and last result", () => {
  const app = harness({ sessions: ["a", "b", "c"] })
  const down = app.pressSearch("ArrowDown")
  assert.equal(down.prevented, true)
  assert.equal(app.rows[0].focused, true)
  const up = app.pressSearch("ArrowUp")
  assert.equal(up.prevented, true)
  assert.equal(app.rows[2].focused, true)
})

test("Enter in the search opens the first result", () => {
  const app = harness({ sessions: ["a", "b"] })
  const event = app.pressSearch("Enter")
  assert.equal(event.prevented, true)
  assert.equal(app.rows[0].clicked, 1)
})

test("Escape in the search clears it", () => {
  const app = harness({ sessions: ["a"] })
  const event = app.pressSearch("Escape")
  assert.equal(event.prevented, true)
  assert.equal(event.stopped, true)
  assert.equal(app.state.cleared, 1)
})

test("the search arrow keys do nothing without results", () => {
  const app = harness({ sessions: [] })
  const event = app.pressSearch("ArrowDown")
  assert.equal(event.prevented, false)
  assert.equal(app.rows.length, 0)
})

test("the search input uses the shared key handler", () => {
  assert.match(wiring, /search\.addEventListener\("keydown", handleSessionSearchKeydown\)/)
})
