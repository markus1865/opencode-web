import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import { addRecentDir, ago, escapeHtml, pushHistory, snippet } from "../public/lib.js"
import { backendHelpers } from "./backend-helpers.mjs"

const source = fs.readFileSync(new URL("../public/js/parts/12-store.js", import.meta.url), "utf8")
const plain = (value) => JSON.parse(JSON.stringify(value))

function fakeStorage() {
  return {
    data: new Map(),
    writes: [],
    removed: [],
    failWrites: false,
    getItem(key) {
      return this.data.has(key) ? this.data.get(key) : null
    },
    setItem(key, value) {
      if (this.failWrites) throw new Error("storage is full")
      this.writes.push([key, String(value)])
      this.data.set(key, String(value))
    },
    removeItem(key) {
      this.removed.push(key)
      this.data.delete(key)
    },
  }
}

function fakeNode() {
  return {
    hidden: true,
    value: "",
    innerHTML: "",
    textContent: "",
    className: "",
    scrollLeft: 0,
    clientWidth: 0,
    scrollWidth: 0,
    focused: false,
    listeners: {},
    addEventListener(type, callback) {
      this.listeners[type] = callback
    },
    classList: { toggle() {} },
    querySelector() {
      return null
    },
    focus() {
      this.focused = true
    },
    setSelectionRange(start, end) {
      this.selectionStart = start
      this.selectionEnd = end
    },
    contains() {
      return false
    },
    scrollIntoView() {},
  }
}

function harness(options = {}) {
  const storage = fakeStorage()
  const nodes = new Map()
  const $ = (selector) => {
    if (!nodes.has(selector)) nodes.set(selector, fakeNode())
    return nodes.get(selector)
  }
  const document = {
    title: "",
    documentElement: {
      style: {
        values: {},
        setProperty(name, value) {
          this.values[name] = value
        },
      },
    },
  }
  const state = {
    sessions: [],
    currentId: null,
    tabs: [],
    closedTabs: [],
    pins: new Set(),
    unread: new Set(),
    questions: new Set(),
    active: new Set(),
    queueItems: [],
    history: [],
    historyIndex: -1,
    historyDraft: "",
    historyMap: {},
    stash: [],
    stashMap: {},
    messages: [],
    mentions: [],
    skillMentions: [],
    recentDirs: [],
    lastModel: null,
    collapsedSessions: new Set(),
    olderOpen: false,
  }
  const calls = {
    selected: [],
    renders: 0,
    toasts: [],
    attachments: 0,
    timeline: 0,
    diffClosed: 0,
    btwClosed: 0,
    queued: 0,
    undo: 0,
    vcs: 0,
    questions: 0,
    header: 0,
    status: 0,
    menuClosed: 0,
    grown: 0,
  }
  const context = vm.createContext({
    state,
    $,
    document,
    localStorage: storage,
    window: { addEventListener() {} },
    config: { recentDirectories: 3, historyLimit: 3, maxClosedTabs: 2, maxTabs: 2, ...options.config },
    esc: escapeHtml,
    snippet,
    ago,
    pushHistory,
    addRecentDir,
    selectSession(sessionID) {
      calls.selected.push(sessionID)
    },
    renderSessions() {
      calls.renders += 1
    },
    toast(message, kind = "") {
      calls.toasts.push({ message, kind })
    },
    closeDiff() {
      calls.diffClosed += 1
    },
    closeBtw() {
      calls.btwClosed += 1
    },
    renderTimeline() {
      calls.timeline += 1
    },
    renderQueue() {
      calls.queued += 1
    },
    renderUndo() {
      calls.undo += 1
    },
    renderVcs() {
      calls.vcs += 1
    },
    renderQuestions() {
      calls.questions += 1
    },
    updateHeader() {
      calls.header += 1
    },
    updateStatus() {
      calls.status += 1
    },
    closePromptMenu() {
      calls.menuClosed += 1
    },
    renderAttachments() {
      calls.attachments += 1
    },
    autoGrow() {
      calls.grown += 1
    },
    setTimeout,
    clearTimeout,
  })
  vm.runInContext(backendHelpers + source, context)
  return { context, state, storage, document, calls, $, run: (code) => vm.runInContext(code, context) }
}

test("readStore returns the parsed value and falls back", () => {
  const app = harness()
  app.storage.setItem("object", JSON.stringify({ keep: 1 }))
  assert.deepEqual(plain(app.run('readStore("object", null)')), { keep: 1 })
  app.storage.setItem("broken", "{not json")
  assert.deepEqual(plain(app.run('readStore("broken", { fallback: true })')), { fallback: true })
  app.storage.setItem("null", "null")
  assert.deepEqual(plain(app.run('readStore("null", ["fallback"])')), ["fallback"])
  assert.deepEqual(plain(app.run('readStore("missing", 7)')), 7)
})

test("writeStore stores JSON and ignores a storage exception", () => {
  const app = harness()
  app.run('writeStore("key", { a: [1] })')
  assert.equal(app.storage.data.get("key"), '{"a":[1]}')
  app.storage.failWrites = true
  assert.doesNotThrow(() => app.run('writeStore("other", 1)'))
  assert.equal(app.storage.writes.length, 1)
})

test("loadTabs drops non-strings and duplicates", () => {
  const app = harness()
  app.storage.setItem("ocweb.tabs", JSON.stringify(["a", 2, null, "a", "b"]))
  app.run("loadTabs()")
  assert.deepEqual(plain(app.state.tabs), ["a", "b"])
})

test("disabled backend tabs stay stored but are not rendered or selected", () => {
  const app = harness({ config: { maxTabs: 4 } })
  app.state.backendEnabled = { copilot: false }
  app.state.tabs = ["ses_1", "cop_1", "ses_2"]
  app.state.currentId = "ses_1"
  app.run("renderTabs()")
  assert.match(app.$("#tabs").innerHTML, /ses_1/)
  assert.doesNotMatch(app.$("#tabs").innerHTML, /cop_1/)
  assert.deepEqual(plain(app.state.tabs), ["ses_1", "cop_1", "ses_2"])
  app.run('closeTab("ses_1")')
  assert.deepEqual(app.calls.selected, ["ses_2"])
})

test("openTab ignores an empty ID and a duplicate", () => {
  const app = harness()
  app.state.tabs = ["a"]
  app.run('openTab("")')
  app.run('openTab("a")')
  assert.deepEqual(plain(app.state.tabs), ["a"])
  assert.equal(app.storage.writes.length, 0)
})

test("openTab persists a new tab", () => {
  const app = harness()
  app.state.tabs = ["a"]
  app.run('openTab("b")')
  assert.deepEqual(plain(app.state.tabs), ["a", "b"])
  assert.equal(app.storage.data.get("ocweb.tabs"), '["a","b"]')
})

test("openTab keeps only the newest tabs at the limit", () => {
  const app = harness()
  app.state.tabs = ["a", "b"]
  app.run('openTab("c")')
  assert.deepEqual(plain(app.state.tabs), ["b", "c"])
  assert.equal(app.storage.data.get("ocweb.tabs"), '["b","c"]')
})

test("openTab keeps one tab when the limit is one", () => {
  const app = harness({ config: { maxTabs: 1 } })
  app.state.tabs = ["a"]
  app.run('openTab("b")')
  assert.deepEqual(plain(app.state.tabs), ["b"])
})

test("loadTabs keeps only the newest tabs at the limit", () => {
  const app = harness()
  app.storage.setItem("ocweb.tabs", JSON.stringify(["a", "b", "c"]))
  app.run("loadTabs()")
  assert.deepEqual(plain(app.state.tabs), ["b", "c"])
})

test("closeTabs removes several tabs and remembers them", () => {
  const app = harness()
  app.state.tabs = ["a", "b", "c"]
  app.state.closedTabs = ["old"]
  app.run('closeTabs(["a","c"])')
  assert.deepEqual(plain(app.state.tabs), ["b"])
  assert.deepEqual(plain(app.state.closedTabs), ["a", "c"])
  assert.equal(app.storage.data.get("ocweb.tabs"), '["b"]')
})

test("closeTab removes the tab and adds it to closed tabs", () => {
  const app = harness()
  app.state.tabs = ["a", "b", "c"]
  app.state.currentId = "a"
  app.run('closeTab("b")')
  assert.deepEqual(plain(app.state.tabs), ["a", "c"])
  assert.deepEqual(plain(app.state.closedTabs), ["b"])
  assert.equal(app.storage.data.get("ocweb.tabs"), '["a","c"]')
})

test("closeTab keeps only the newest closed tabs", () => {
  const app = harness()
  app.state.tabs = ["a", "b", "c", "d"]
  app.state.closedTabs = ["old-1", "old-2"]
  app.state.currentId = "a"
  app.run('closeTab("d")')
  assert.deepEqual(plain(app.state.closedTabs), ["old-2", "d"])
})

test("closeTab selects the next tab", () => {
  const app = harness()
  app.state.tabs = ["a", "b", "c"]
  app.state.currentId = "b"
  app.run('closeTab("b")')
  assert.deepEqual(plain(app.state.tabs), ["a", "c"])
  assert.deepEqual(app.calls.selected, ["c"])
})

test("closeTab selects the previous tab when the last tab closes", () => {
  const app = harness()
  app.state.tabs = ["a", "b"]
  app.state.currentId = "b"
  app.run('closeTab("b")')
  assert.deepEqual(app.calls.selected, ["a"])
})

test("closeTab clears the current session when no tab remains", () => {
  const app = harness()
  app.state.tabs = ["a"]
  app.state.currentId = "a"
  app.storage.setItem("ocweb.session", "a")
  app.run('closeTab("a")')
  assert.deepEqual(plain(app.state.tabs), [])
  assert.equal(app.state.currentId, null)
  assert.equal(app.storage.data.has("ocweb.session"), false)
  assert.deepEqual(app.calls.selected, [])
  assert.equal(app.calls.renders, 1)
})

test("reopenTab opens the newest closed tab", () => {
  const app = harness()
  app.state.closedTabs = ["a", "b"]
  app.run("reopenTab()")
  assert.deepEqual(app.calls.selected, ["b"])
  assert.deepEqual(plain(app.state.closedTabs), ["a"])
})

test("reopenTab skips a falsy entry", () => {
  const app = harness()
  app.state.closedTabs = ["a", null]
  app.run("reopenTab()")
  assert.deepEqual(app.calls.selected, ["a"])
  assert.deepEqual(plain(app.state.closedTabs), [])
})

test("reopenTab reports an empty closed list", () => {
  const app = harness()
  app.run("reopenTab()")
  assert.deepEqual(app.calls.selected, [])
  assert.deepEqual(app.calls.toasts, [{ message: "No closed tab", kind: "" }])
})

test("togglePin rejects a child session", () => {
  const app = harness()
  app.state.sessions = [{ id: "child", parentID: "root" }]
  app.run('togglePin("child")')
  assert.deepEqual([...app.state.pins], [])
  assert.deepEqual(app.calls.toasts, [{ message: "Pin a root session.", kind: "error" }])
  assert.equal(app.calls.renders, 0)
  assert.equal(app.storage.writes.length, 0)
})

test("togglePin rejects an archived session", () => {
  const app = harness()
  app.state.sessions = [{ id: "old" }]
  app.state.archivedSessions = [{ id: "old", time: { archived: 1 } }]
  app.run('togglePin("old")')
  assert.deepEqual([...app.state.pins], [])
  assert.deepEqual(app.calls.toasts, [
    { message: "Restore the session before you pin it.", kind: "error" },
  ])
  assert.equal(app.calls.renders, 0)
  assert.equal(app.storage.writes.length, 0)
})

test("togglePin toggles a root session, persists and renders", () => {
  const app = harness()
  app.state.sessions = [{ id: "root" }]
  app.run('togglePin("root")')
  assert.deepEqual([...app.state.pins], ["root"])
  assert.equal(app.storage.data.get("ocweb.pins"), '["root"]')
  assert.equal(app.calls.renders, 1)
  app.run('togglePin("root")')
  assert.deepEqual([...app.state.pins], [])
  assert.equal(app.storage.data.get("ocweb.pins"), "[]")
  assert.equal(app.calls.renders, 2)
  assert.deepEqual(
    app.calls.toasts.map((toast) => toast.message),
    ["Session pinned", "Session unpinned"],
  )
})

test("markUnread ignores the current session and duplicates", () => {
  const app = harness()
  app.state.currentId = "a"
  app.run("updateDocumentTitle()")
  app.run('markUnread("a")')
  assert.equal(app.state.unread.size, 0)
  assert.equal(app.calls.renders, 0)
  assert.equal(app.document.title, "opencode")
  app.run('markUnread("b")')
  assert.deepEqual([...app.state.unread], ["b"])
  assert.equal(app.calls.renders, 1)
  assert.equal(app.document.title, "(1) opencode")
  app.run('markUnread("b")')
  assert.equal(app.state.unread.size, 1)
  assert.equal(app.calls.renders, 1)
})

test("clearUnread updates the title and renders", () => {
  const app = harness()
  app.state.unread = new Set(["a", "b"])
  app.run("clearUnread('a')")
  assert.deepEqual([...app.state.unread], ["b"])
  assert.equal(app.document.title, "(1) opencode")
  assert.equal(app.calls.renders, 1)
  app.run("clearUnread('missing')")
  assert.equal(app.calls.renders, 1)
})

test("loadPins falls back to filtered browser pins if the server is unavailable", async () => {
  const app = harness()
  app.storage.setItem("ocweb.pins", JSON.stringify(["a", 7, null, "b", "a"]))
  await app.run("loadPins()")
  assert.deepEqual([...app.state.pins], ["a", "b"])
  assert.equal(app.calls.toasts.at(-1).message, "Could not load shared pins; using browser pins.")
})

test("persistPins writes an array", () => {
  const app = harness()
  app.state.pins = new Set(["b", "a"])
  app.run("persistPins()")
  assert.deepEqual(plain(JSON.parse(app.storage.data.get("ocweb.pins"))), ["b", "a"])
})

test("loadHistoryStore rejects a non-object value", () => {
  const app = harness()
  app.state.historyMap = { old: ["value"] }
  app.storage.setItem("ocweb.history", JSON.stringify("text"))
  app.run("loadHistoryStore()")
  assert.deepEqual(plain(app.state.historyMap), {})
})

test("historyFor returns an empty list for a missing or non-array value", () => {
  const app = harness()
  app.state.historyMap = { list: ["a"], other: "nope" }
  assert.deepEqual(plain(app.run('historyFor("list")')), ["a"])
  assert.deepEqual(plain(app.run('historyFor("missing")')), [])
  assert.deepEqual(plain(app.run('historyFor("other")')), [])
})

test("rememberPrompt ignores no session, empty text and slash commands", () => {
  const app = harness()
  app.state.currentId = null
  app.run('rememberPrompt("hello")')
  app.state.currentId = "s"
  app.run('rememberPrompt("   ")')
  app.run('rememberPrompt("/help")')
  assert.deepEqual(plain(app.state.historyMap), {})
  assert.equal(app.storage.writes.length, 0)
})

test("rememberPrompt dedupes, applies the limit and resets the index", () => {
  const app = harness()
  app.state.currentId = "s"
  app.state.historyMap = { s: ["one", "two", "three"] }
  app.state.historyIndex = 2
  app.run('rememberPrompt("two")')
  assert.deepEqual(plain(app.state.historyMap.s), ["two", "one", "three"])
  assert.deepEqual(plain(app.state.history), ["two", "one", "three"])
  assert.equal(app.state.historyIndex, -1)
  app.run('rememberPrompt("four")')
  assert.deepEqual(plain(app.state.historyMap.s), ["four", "two", "one"])
  assert.deepEqual(plain(JSON.parse(app.storage.data.get("ocweb.history"))), {
    s: ["four", "two", "one"],
  })
})

test("historyStep moves down and clamps at the oldest item", () => {
  const app = harness()
  app.state.history = ["new", "old"]
  app.state.historyIndex = -1
  app.$("#input").value = "draft"
  assert.equal(app.run("historyStep(1)"), true)
  assert.equal(app.state.historyIndex, 0)
  assert.equal(app.state.historyDraft, "draft")
  assert.equal(app.$("#input").value, "new")
  app.run("historyStep(1)")
  assert.equal(app.state.historyIndex, 1)
  assert.equal(app.$("#input").value, "old")
  app.run("historyStep(1)")
  assert.equal(app.state.historyIndex, 1)
  assert.equal(app.$("#input").value, "old")
  assert.equal(app.$("#input").selectionStart, 3)
})

test("historyStep moves up and restores the draft at the top", () => {
  const app = harness()
  app.state.history = ["new", "old"]
  app.state.historyIndex = 1
  app.state.historyDraft = "draft"
  app.run("historyStep(-1)")
  assert.equal(app.state.historyIndex, 0)
  assert.equal(app.$("#input").value, "new")
  app.run("historyStep(-1)")
  assert.equal(app.state.historyIndex, -1)
  assert.equal(app.$("#input").value, "draft")
})

test("historyStep returns false for an empty history", () => {
  const app = harness()
  app.state.history = []
  assert.equal(app.run("historyStep(1)"), false)
  assert.equal(app.$("#input").value, "")
})

test("stashPrompt rejects no session and empty text", () => {
  const app = harness()
  app.run("stashPrompt()")
  assert.deepEqual(app.calls.toasts, [{ message: "Select a session first.", kind: "error" }])
  app.state.currentId = "s"
  app.$("#input").value = "   "
  app.run("stashPrompt()")
  assert.equal(app.calls.toasts.length, 2)
  assert.equal(app.calls.toasts[1].message, "Type a prompt to stash.")
  assert.deepEqual(plain(app.state.stashMap), {})
  assert.equal(app.storage.writes.length, 0)
})

test("stashPrompt pushes an entry, persists and clears the input", () => {
  const app = harness()
  app.run("Date.now = () => 1700000000000")
  app.state.currentId = "s"
  app.$("#input").value = "  hello  "
  app.run("stashPrompt()")
  assert.deepEqual(plain(app.state.stashMap.s), [{ text: "hello", time: 1700000000000 }])
  assert.deepEqual(plain(app.state.stash), [{ text: "hello", time: 1700000000000 }])
  assert.equal(app.$("#input").value, "")
  assert.deepEqual(plain(JSON.parse(app.storage.data.get("ocweb.stash"))), {
    s: [{ text: "hello", time: 1700000000000 }],
  })
  assert.equal(app.calls.toasts[0].message, "Stashed (1)")
  assert.equal(app.calls.menuClosed, 1)
  assert.equal(app.calls.attachments, 1)
  assert.equal(app.calls.grown, 1)
})

test("popStash restores the newest entry and removes it", () => {
  const app = harness()
  app.state.currentId = "s"
  app.state.stashMap = { s: [{ text: "one", time: 1 }, { text: "two", time: 2 }] }
  app.state.stash = app.state.stashMap.s
  app.run("popStash()")
  assert.equal(app.$("#input").value, "two")
  assert.deepEqual(plain(app.state.stashMap.s), [{ text: "one", time: 1 }])
  assert.deepEqual(plain(JSON.parse(app.storage.data.get("ocweb.stash"))), {
    s: [{ text: "one", time: 1 }],
  })
  assert.equal(app.$("#input").focused, true)
  assert.equal(app.calls.toasts[0].message, "Stash restored")
})

test("popStash handles an empty stash", () => {
  const app = harness()
  app.state.currentId = "s"
  app.run("popStash()")
  assert.deepEqual(app.calls.toasts, [{ message: "Stash is empty.", kind: "" }])
  assert.equal(app.storage.writes.length, 0)
  assert.equal(app.$("#input").value, "")
})

test("restoreStash removes the chosen index and closes the panel", () => {
  const app = harness()
  app.state.currentId = "s"
  app.state.stash = [{ text: "one", time: 1 }, { text: "two", time: 2 }]
  app.state.stashMap = { s: app.state.stash }
  app.$("#stash-wrap").hidden = false
  app.run("restoreStash(0)")
  assert.equal(app.$("#input").value, "one")
  assert.deepEqual(plain(app.state.stash), [{ text: "two", time: 2 }])
  assert.deepEqual(plain(app.state.stashMap.s), [{ text: "two", time: 2 }])
  assert.equal(app.$("#stash-wrap").hidden, true)
  assert.equal(app.$("#input").focused, true)
  assert.deepEqual(plain(JSON.parse(app.storage.data.get("ocweb.stash"))), {
    s: [{ text: "two", time: 2 }],
  })
})

test("restoreStash ignores a missing entry or session", () => {
  const app = harness()
  app.$("#input").value = "keep"
  app.state.stash = [{ text: "one", time: 1 }]
  app.run("restoreStash(5)")
  assert.equal(app.$("#input").value, "keep")
  app.state.currentId = null
  app.run("restoreStash(0)")
  assert.equal(app.$("#input").value, "keep")
  assert.equal(app.storage.writes.length, 0)
})

test("renderStash shows the empty state", () => {
  const app = harness()
  app.state.stash = []
  app.run("renderStash()")
  assert.match(app.$("#stash-list").innerHTML, /stash is empty/)
})

test("renderStash escapes entry text", () => {
  const app = harness()
  app.state.stash = [{ text: '<b> & "x"', time: 0 }]
  app.run("renderStash()")
  const html = app.$("#stash-list").innerHTML
  assert.match(html, /data-stash="0"/)
  assert.match(html, /&lt;b&gt; &amp; &quot;x&quot;/)
  assert.doesNotMatch(html, /<b>/)
})

test("loadRecentDirs keeps only absolute strings and applies the limit", () => {
  const app = harness()
  app.storage.setItem("ocweb.dirs", JSON.stringify(["/a", "relative", 7, null, "/b", "/c", "/d"]))
  app.run("loadRecentDirs()")
  assert.deepEqual(plain(app.state.recentDirs), ["/a", "/b", "/c"])
})

test("loadRecentDirs falls back on invalid JSON", () => {
  const app = harness()
  app.state.recentDirs = ["/old"]
  app.storage.setItem("ocweb.dirs", "{")
  app.run("loadRecentDirs()")
  assert.deepEqual(plain(app.state.recentDirs), [])
})

test("rememberDir dedupes and moves an entry to the front", () => {
  const app = harness()
  app.state.recentDirs = ["/a", "/b"]
  app.run('rememberDir("/b")')
  assert.deepEqual(plain(app.state.recentDirs), ["/b", "/a"])
  assert.deepEqual(plain(JSON.parse(app.storage.data.get("ocweb.dirs"))), ["/b", "/a"])
})

test("rememberDir applies the limit", () => {
  const app = harness()
  app.state.recentDirs = ["/a", "/b", "/c"]
  app.run('rememberDir("/d")')
  assert.deepEqual(plain(app.state.recentDirs), ["/d", "/a", "/b"])
})

test("seedRecentDirs does nothing when recent dirs exist", () => {
  const app = harness()
  app.state.recentDirs = ["/keep"]
  app.run('seedRecentDirs([{ location: { directory: "/new" } }])')
  assert.deepEqual(plain(app.state.recentDirs), ["/keep"])
  assert.equal(app.storage.writes.length, 0)
})

test("seedRecentDirs collects unique absolute directories and applies the limit", () => {
  const app = harness()
  app.state.recentDirs = []
  app.run(`seedRecentDirs([
    { location: { directory: "/a" } },
    { location: { directory: "relative" } },
    { location: { directory: "/a" } },
    { location: { directory: "/b" } },
    {},
    { location: { directory: "/c" } },
    { location: { directory: "/d" } },
  ])`)
  assert.deepEqual(plain(app.state.recentDirs), ["/a", "/b", "/c"])
  assert.deepEqual(plain(JSON.parse(app.storage.data.get("ocweb.dirs"))), ["/a", "/b", "/c"])
})

test("loadLastModel keeps a valid model and rejects invalid values", () => {
  const app = harness()
  app.storage.setItem(
    "ocweb.model",
    JSON.stringify({ id: "m", providerID: "p", variant: "high", name: "Model" }),
  )
  assert.deepEqual(plain(app.run("loadLastModel()")), {
    id: "m",
    providerID: "p",
    variant: "high",
    name: "Model",
  })
  app.storage.setItem("ocweb.model", JSON.stringify({ id: "m" }))
  assert.equal(app.run("loadLastModel()"), null)
  app.storage.setItem("ocweb.model", "{")
  assert.equal(app.run("loadLastModel()"), null)
})

test("rememberModel stores the optional variant", () => {
  const app = harness()
  app.run('rememberModel({ id: "m", providerID: "p", name: "Model", variant: "high" })')
  assert.deepEqual(plain(app.state.lastModel), { id: "m", providerID: "p", variant: "high" })
  assert.deepEqual(plain(JSON.parse(app.storage.data.get("ocweb.model"))), {
    id: "m",
    providerID: "p",
    variant: "high",
  })
  app.run('rememberModel({ id: "n", providerID: "q" })')
  assert.deepEqual(plain(app.state.lastModel), { id: "n", providerID: "q" })
  assert.deepEqual(plain(JSON.parse(app.storage.data.get("ocweb.model"))), {
    id: "n",
    providerID: "q",
  })
})

test("loadCollapsedSessions filters non-strings and falls back on invalid JSON", () => {
  const app = harness()
  app.storage.setItem("ocweb.collapsed", JSON.stringify(["a", 1, "b"]))
  app.run("loadCollapsedSessions()")
  assert.deepEqual([...app.state.collapsedSessions], ["a", "b"])
  app.storage.setItem("ocweb.collapsed", "{")
  app.run("loadCollapsedSessions()")
  assert.equal(app.state.collapsedSessions.size, 0)
})

test("toggleSessionGroup updates the state", () => {
  const app = harness()
  app.run('toggleSessionGroup("root")')
  assert.deepEqual([...app.state.collapsedSessions], ["root"])
  assert.deepEqual(plain(JSON.parse(app.storage.data.get("ocweb.collapsed"))), ["root"])
  assert.equal(app.calls.renders, 1)
  app.run('toggleSessionGroup("root")')
  assert.equal(app.state.collapsedSessions.size, 0)
  assert.equal(app.calls.renders, 2)
})

test("toggleOlderSessions updates the state", () => {
  const app = harness()
  app.run("toggleOlderSessions()")
  assert.equal(app.state.olderOpen, true)
  app.run("toggleOlderSessions()")
  assert.equal(app.state.olderOpen, false)
  assert.equal(app.calls.renders, 2)
})

test("updateDocumentTitle shows the unread count", () => {
  const app = harness()
  app.state.unread = new Set(["a", "b"])
  app.run("updateDocumentTitle()")
  assert.equal(app.document.title, "(2) opencode")
  app.state.unread = new Set()
  app.run("updateDocumentTitle()")
  assert.equal(app.document.title, "opencode")
})
