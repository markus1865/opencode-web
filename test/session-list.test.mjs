import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import { backendHelpers } from "./backend-helpers.mjs"
import {
  ago,
  contextMeter,
  escapeHtml,
  promptTime,
  sortByPrompted,
  thinkbarState,
  workbarState,
} from "../public/lib.js"

const part = fs.readFileSync(new URL("../public/js/parts/04-sessions.js", import.meta.url), "utf8")
const listStart = part.indexOf("function visibleSessions()")
const listEnd = part.indexOf("function updateHeader()")
const usageStart = part.indexOf("function usageParts()")
const usageEnd = part.indexOf("function updateStatus()")
const workbarStart = part.indexOf("function updateWorkbar()")
const workbarEnd = part.indexOf("function setBusy(")

const plain = (value) => JSON.parse(JSON.stringify(value))
const ids = (sessions) => plain(sessions).map((session) => session.id)
const session = (id, extra = {}) => ({ id, title: id, time: { created: 0 }, ...extra })

function harness() {
  const nodes = new Map()
  const $ = (selector) => {
    if (!nodes.has(selector)) {
      nodes.set(selector, {
        hidden: true,
        innerHTML: "",
        dataset: {},
        value: "",
        scrollTop: 0,
        setAttribute(name, value) { this[name] = value },
        focus() {},
        contains() {
          return false
        },
        querySelectorAll() {
          return []
        },
      })
    }
    return nodes.get(selector)
  }
  const timers = []
  const cleared = []
  let timerID = 0
  const calls = { renders: 0, toasts: [] }
  const state = {
    sessions: [],
    archivedSessions: [],
    query: "",
    searchResults: null,
    searchToken: 0,
    searchTimer: null,
    pins: new Set(),
    unread: new Set(),
    active: new Set(),
    questions: new Set(),
    permissions: [],
    forms: [],
    currentId: null,
    collapsedSessions: new Set(),
    selectedSessions: new Set(),
    selectionAnchor: null,
    olderOpen: false,
    messages: [],
    modelList: [],
    limits: null,
  }
  const context = vm.createContext({
    state,
    $,
    document: { activeElement: null },
    config: { recentSessions: 2, sessionPageSize: 300 },
    esc: escapeHtml,
    ago,
    promptTime,
    sortByPrompted,
    contextMeter,
    thinkbarState,
    workbarState,
    renderTabs() {
      calls.renders += 1
    },
    toast(message, kind = "") {
      calls.toasts.push({ message, kind })
    },
    api: async () => ({ data: [] }),
    setTimeout(callback) {
      timerID += 1
      timers.push({ id: timerID, callback })
      return timerID
    },
    clearTimeout(id) {
      cleared.push(id)
    },
    fullStamp() {
      return "STAMP"
    },
    modelEntry(model) {
      if (!model) return null
      return (
        state.modelList.find(
          (entry) => entry.providerID === model.providerID && entry.id === model.id,
        ) || null
      )
    },
    modelName(model) {
      return model ? `${model.providerID}/${model.id}` : ""
    },
    currentModel() {
      return state.currentModel || null
    },
  })
  assert.ok(listStart >= 0 && listEnd > listStart, "session list source exists")
  assert.ok(usageStart >= 0 && usageEnd > usageStart, "usage source exists")
  assert.ok(workbarStart >= 0 && workbarEnd > workbarStart, "workbar source exists")
  vm.runInContext(backendHelpers, context)
  vm.runInContext(part.slice(listStart, listEnd), context)
  vm.runInContext(part.slice(usageStart, usageEnd), context)
  vm.runInContext(part.slice(workbarStart, workbarEnd), context)
  return { context, state, $, calls, timers, cleared, run: (code) => vm.runInContext(code, context) }
}

test("search hides sessions from disabled backends", async () => {
  const app = harness()
  app.state.backendEnabled = { copilot: false }
  app.state.query = "match"
  app.context.api = async () => ({ data: [session("ses_1"), session("cop_1")] })
  await app.context.searchSessions("match")
  assert.deepEqual(ids(app.state.searchResults), ["ses_1"])
})

test("visibleSessions returns all sessions without a query", () => {
  const app = harness()
  app.state.sessions = [session("a"), session("b")]
  assert.deepEqual(ids(app.run("visibleSessions()")), ["a", "b"])
})

test("visibleSessions filters by title and directory", () => {
  const app = harness()
  app.state.query = "bug"
  app.state.sessions = [
    session("title", { title: "Fix Bug" }),
    session("dir", { title: "Other", location: { directory: "/work/bug" } }),
    session("none", { title: "Other", location: { directory: "/work" } }),
  ]
  assert.deepEqual(ids(app.run("visibleSessions()")), ["title", "dir"])
})

test("visibleSessions matches partial IDs case-insensitively, including archived sessions", () => {
  const app = harness()
  app.state.query = "ABC"
  app.state.sessions = [session("ses_abc123", { title: "Unrelated" })]
  app.state.archivedSessions = [session("cop_ABC456", { title: "Old work" })]
  assert.deepEqual(ids(app.run("visibleSessions()")), ["ses_abc123", "cop_ABC456"])
})

test("visibleSessions hides a session with a missing parent", () => {
  const app = harness()
  app.state.sessions = [
    session("root"),
    session("child", { parentID: "root" }),
    session("orphan", { parentID: "gone" }),
  ]
  assert.deepEqual(ids(app.run("visibleSessions()")), ["root", "child"])
})

test("visibleSessions hides a session with a missing ancestor", () => {
  const app = harness()
  app.state.sessions = [
    session("parent", { parentID: "gone" }),
    session("child", { parentID: "parent" }),
  ]
  assert.deepEqual(ids(app.run("visibleSessions()")), [])
})

test("visibleSessions keeps a child whose parent is archived", () => {
  const app = harness()
  app.state.sessions = [session("child", { parentID: "archived-root" })]
  app.state.archivedSessions = [session("archived-root", { time: { archived: 1 } })]
  assert.deepEqual(ids(app.run("visibleSessions()")), ["child"])
})

test("visibleSessions merges remote results, dedupes by ID and sorts by prompt", () => {
  const app = harness()
  app.state.query = "x"
  app.state.sessions = [
    session("local", { title: "x", time: { created: 100 } }),
    session("shared", { title: "x", time: { created: 300 } }),
  ]
  app.state.searchResults = [
    { id: "shared", title: "remote copy", time: { created: 300 } },
    { id: "remote", title: "x", time: { created: 200 } },
  ]
  const result = plain(app.run("visibleSessions()"))
  assert.deepEqual(result.map((item) => item.id), ["shared", "remote", "local"])
  assert.equal(result[0].title, "x")
})

test("visibleSessions includes archived sessions in the search results", () => {
  const app = harness()
  app.state.query = "bug"
  app.state.sessions = [session("active", { title: "Active bug", time: { created: 2 } })]
  app.state.archivedSessions = [
    session("archived", { title: "Old bug", time: { created: 1, archived: 10 } }),
  ]
  assert.deepEqual(ids(app.run("visibleSessions()")), ["active", "archived"])
})

test("olderSessionIDs includes older roots and their children, but excludes recent and pinned roots", () => {
  const app = harness()
  app.state.sessions = [
    session("old", { time: { created: 1 } }),
    session("middle", { time: { created: 2 } }),
    session("new", { time: { created: 3 } }),
    session("pinned", { time: { created: 4 } }),
    session("old-child", { parentID: "old", time: { created: 1 } }),
  ]
  app.state.pins.add("pinned")
  assert.deepEqual(plain(app.run("olderSessionIDs()")), ["old", "old-child"])
})

test("sessionTree sorts roots, groups children and collects sorted orphans", () => {
  const app = harness()
  app.state.sessions = [
    session("root-old", { time: { created: 10 } }),
    session("root-new", { time: { created: 30 } }),
    session("child-old", { parentID: "root-old", time: { created: 15 } }),
    session("child-new", { parentID: "root-new", time: { created: 25 } }),
    session("orphan-old", { parentID: "missing", time: { created: 5 } }),
    session("orphan-new", { parentID: "missing", time: { created: 40 } }),
  ]
  const tree = app.run("sessionTree(state.sessions)")
  assert.deepEqual(ids(tree.roots), ["root-new", "root-old"])
  assert.deepEqual(ids(tree.groups.get("root-new")), ["child-new"])
  assert.deepEqual(ids(tree.groups.get("root-old")), ["child-old"])
  assert.deepEqual(ids(tree.orphans), ["orphan-new", "orphan-old"])
})

test("sessionRows hides collapsed children unless a search is active", () => {
  const app = harness()
  app.state.roots = [session("root", { time: { created: 2 } })]
  app.state.groups = new Map([
    ["root", [session("child", { parentID: "root", time: { created: 1 } })]],
  ])
  app.state.query = ""
  app.state.collapsedSessions = new Set(["root"])
  const collapsed = app.run("sessionRows(state.roots, state.groups)").join("\n")
  assert.match(collapsed, /data-session="root"/)
  assert.doesNotMatch(collapsed, /data-session="child"/)
  app.state.query = "child"
  const searching = app.run("sessionRows(state.roots, state.groups)").join("\n")
  assert.match(searching, /data-session="child"/)
})

test("sessionRows shows the fold control only when children exist", () => {
  const app = harness()
  app.state.roots = [session("root"), session("solo")]
  app.state.groups = new Map([["root", [session("child", { parentID: "root" })]]])
  const rows = plain(app.run("sessionRows(state.roots, state.groups)"))
  const root = rows.find((html) => html.includes('data-session="root"'))
  const solo = rows.find((html) => html.includes('data-session="solo"'))
  assert.match(root, /class="session-fold" data-fold="root"/)
  assert.doesNotMatch(solo, /session-fold/)
})

test("sessionRow escapes the title and directory", () => {
  const app = harness()
  const html = app.run(
    'sessionRow({ id: "s", title: "<b> & \\"q\\"", location: { directory: "/work/dir&one" } })',
  )
  assert.match(html, /&lt;b&gt; &amp; &quot;q&quot;/)
  assert.match(html, /dir&amp;one/)
  assert.doesNotMatch(html, /\/work\/dir/)
})

test("sessionRow shows a short backend label only when both backends run", () => {
  const app = harness()
  app.state.opencode = { available: true }
  app.state.copilot = { available: true, connected: false }
  assert.match(app.run('sessionRow({ id: "ses_1" })'), /class="s-backend opencode"[^>]*>oc</)
  assert.match(app.run('sessionRow({ id: "cop_1" })'), /class="s-backend copilot"[^>]*>cc</)
  app.state.copilot.available = false
  assert.doesNotMatch(app.run('sessionRow({ id: "cop_1" })'), /s-backend/)
  app.state.opencode.available = false
  app.state.copilot.available = true
  assert.doesNotMatch(app.run('sessionRow({ id: "cop_1" })'), /s-backend/)
})

test("sessionRow applies waiting, running and unread precedence", () => {
  const app = harness()
  app.state.questions = new Set(["waiting"])
  app.state.active = new Set(["waiting", "running"])
  app.state.unread = new Set(["waiting", "running", "unread"])
  assert.match(app.run('sessionRow({ id: "waiting" })'), /s-dot waiting/)
  assert.match(app.run('sessionRow({ id: "running" })'), /s-dot running/)
  assert.match(app.run('sessionRow({ id: "unread" })'), /s-dot unread/)
})

test("sessionRow shows a child activity state on the root", () => {
  const app = harness()
  app.state.sessions = [session("root"), session("child", { parentID: "root" })]
  app.state.questions = new Set(["child"])
  app.state.active = new Set(["child"])
  assert.match(app.run('sessionRow({ id: "root" })'), /s-dot waiting/)
})

test("sessionRow marks the current session", () => {
  const app = harness()
  app.state.currentId = "s"
  const html = app.run('sessionRow({ id: "s" })')
  assert.match(html, /session-wrap current/)
  assert.match(html, /class="session current /)
})

test("sessionRow marks a selected session", () => {
  const app = harness()
  app.state.selectedSessions.add("s")
  const html = app.run('sessionRow({ id: "s", title: "Work" })')
  assert.match(html, /class="session-wrap [^"]*\bselected\b/)
})

test("updateSessionSelection toggles a session and keeps the anchor", () => {
  const app = harness()
  app.state.sessions = [session("a"), session("b")]
  app.run('updateSessionSelection("a", "toggle", ["a", "b"])')
  assert.deepEqual([...app.state.selectedSessions], ["a"])
  assert.equal(app.state.selectionAnchor, "a")
  app.run('updateSessionSelection("b", "toggle", ["a", "b"])')
  assert.deepEqual([...app.state.selectedSessions], ["a", "b"])
  app.run('updateSessionSelection("a", "toggle", ["a", "b"])')
  assert.deepEqual([...app.state.selectedSessions], ["b"])
})

test("updateSessionSelection selects a range from the anchor", () => {
  const app = harness()
  app.state.sessions = [session("a"), session("b"), session("c"), session("d")]
  app.run('updateSessionSelection("b", "toggle", ["a", "b", "c", "d"])')
  app.run('updateSessionSelection("d", "range", ["a", "b", "c", "d"])')
  assert.deepEqual([...app.state.selectedSessions], ["b", "c", "d"])
  assert.equal(app.state.selectionAnchor, "b")
})

test("updateSessionSelection adds a range to the selection", () => {
  const app = harness()
  app.state.sessions = [session("a"), session("b"), session("c"), session("d")]
  app.state.selectedSessions.add("a")
  app.state.selectionAnchor = "b"
  app.run('updateSessionSelection("c", "range-add", ["a", "b", "c", "d"])')
  assert.deepEqual([...app.state.selectedSessions], ["a", "b", "c"])
})

test("renderSessionSelectionBar shows the count and drops unloaded sessions", () => {
  const app = harness()
  app.state.sessions = [session("a")]
  app.state.selectedSessions = new Set(["a", "gone"])
  app.run("renderSessions()")
  assert.equal(app.$("#session-selection").hidden, false)
  assert.equal(app.$("#selection-count").textContent, "1 selected")
  assert.deepEqual([...app.state.selectedSessions], ["a"])
  app.state.selectedSessions.clear()
  app.run("renderSessions()")
  assert.equal(app.$("#session-selection").hidden, true)
})

test("sessionRow shows a pin control for a root session", () => {
  const app = harness()
  const html = app.run('sessionRow({ id: "s", title: "Work" })')
  assert.match(html, /class="session-pin" data-pin="s"/)
  assert.match(html, /title="Pin session to the top"/)
  assert.match(html, /aria-label="Pin Work"/)
  assert.match(html, /aria-pressed="false"/)
})

test("sessionRow marks a pinned session and offers unpin", () => {
  const app = harness()
  app.state.pins.add("s")
  const html = app.run('sessionRow({ id: "s", title: "Work" })')
  assert.match(html, /class="session-wrap [^"]*\broot\b[^"]*pinned/)
  assert.match(html, /class="session-pin on"/)
  assert.match(html, /title="Unpin session"/)
  assert.match(html, /aria-label="Unpin Work"/)
  assert.match(html, /aria-pressed="true"/)
})

test("sessionRow hides the pin control for a child or an archived session", () => {
  const app = harness()
  assert.doesNotMatch(app.run('sessionRow({ id: "child", parentID: "root" })'), /data-pin=/)
  app.state.archivedSessions = [session("old", { title: "Old" })]
  assert.doesNotMatch(app.run('sessionRow({ id: "old", title: "Old" })'), /data-pin=/)
})

test("sessionRow shows the child count and fold state", () => {
  const app = harness()
  const two = app.run('sessionRow({ id: "s" }, 2)')
  assert.match(two, /2 sub</)
  assert.match(two, /title="Hide 2 subagents"/)
  assert.match(two, /class="session-fold"/)
  const one = app.run('sessionRow({ id: "s" }, 1, true)')
  assert.match(one, /1 sub</)
  assert.match(one, /title="Show 1 subagent"/)
  assert.match(one, /▸/)
  const none = app.run('sessionRow({ id: "s" })')
  assert.doesNotMatch(none, /session-fold/)
})

test("sessionRow marks a child session with an arrow", () => {
  const app = harness()
  const html = app.run('sessionRow({ id: "child", parentID: "root", title: "Child" })')
  assert.match(html, /s-arrow/)
  assert.match(html, /class="session[^"]*\bsub\b/)
})

test("sessionRow shows an archive button for an active session", () => {
  const app = harness()
  const html = app.run('sessionRow({ id: "s", title: "Work" })')
  assert.match(html, /class="session-archive" data-archive="s"/)
  assert.match(html, /title="Archive session"/)
  assert.match(html, /aria-label="Archive Work"/)
  assert.doesNotMatch(html, /data-restore/)
})

test("sessionRow shows a restore button for an archived session", () => {
  const app = harness()
  app.state.archivedSessions = [session("old", { title: "Old work" })]
  const html = app.run('sessionRow({ id: "old", title: "Old work" })')
  assert.match(html, /class="session-wrap [^"]*archived/)
  assert.match(html, /class="session-archive restore" data-restore="old"/)
  assert.match(html, /title="Restore session"/)
  assert.match(html, /aria-label="Restore Old work"/)
  assert.doesNotMatch(html, /data-archive=/)
})

test("sessionRow marks an archived search result from the server", () => {
  const app = harness()
  app.state.query = "old"
  const html = app.run(
    'sessionRow({ id: "old", title: "Old work", time: { archived: 10 } })',
  )
  assert.match(html, /class="session-wrap [^"]*archived/)
  assert.match(html, /data-restore="old"/)
  assert.match(html, /s-archived">archived/)
})

test("searchSessions asks for active and archived sessions", async () => {
  const app = harness()
  const calls = []
  app.context.api = async (url) => {
    calls.push(url)
    return { data: [] }
  }
  app.state.query = "old"
  await app.run('searchSessions("old")')
  assert.equal(calls.length, 1)
  assert.match(calls[0], /\/api\/session\?limit=300&order=desc&search=old$/)
  assert.doesNotMatch(calls[0], /archived=/)
})

test("searchSessions looks up an exact ID outside loaded sessions and validates its ancestors", async () => {
  const app = harness()
  app.state.query = "ses_old"
  const calls = []
  app.context.api = async (url) => {
    calls.push(url)
    if (url.includes("?")) return { data: [] }
    if (url.endsWith("ses_old")) return { data: session("ses_old", { title: "Old work", parentID: "ses_parent", time: { archived: 1 } }) }
    if (url.endsWith("ses_parent")) return { data: session("ses_parent") }
    throw new Error("404 Not Found")
  }
  await app.context.searchSessions("ses_old")
  assert.deepEqual(ids(app.state.searchResults), ["ses_old"])
  assert.deepEqual(ids(app.run("visibleSessions()")), ["ses_old"])
  assert.ok(calls.includes("/api/session/ses_old"))
  assert.ok(calls.includes("/api/session/ses_parent"))
  app.run('setQuery("")')
  assert.equal(app.state.searchAncestors, null)
})

test("searchSessions keeps normal search results when an ID lookup fails", async () => {
  const app = harness()
  app.state.query = "ses_missing"
  app.context.api = async (url) => {
    if (url.includes("?")) return { data: [session("ses_other")] }
    throw new Error("404 Not Found")
  }
  await app.context.searchSessions("ses_missing")
  assert.deepEqual(ids(app.state.searchResults), ["ses_other"])
  assert.deepEqual(app.calls.toasts, [])
})

test("searchSessions does not look up IDs from disabled backends", async () => {
  const app = harness()
  app.state.backendEnabled = { copilot: false }
  app.state.query = "cop_disabled"
  const calls = []
  app.context.api = async (url) => { calls.push(url); return { data: [] } }
  await app.context.searchSessions("cop_disabled")
  assert.equal(calls.length, 1)
  assert.match(calls[0], /\?limit=/)
})

test("searchSessions ignores a stale ID lookup and its ancestors", async () => {
  const app = harness()
  app.state.query = "ses_old"
  let finishLookup
  app.context.api = (url) => {
    if (url.includes("?")) return Promise.resolve({ data: [] })
    return new Promise((resolve) => { finishLookup = resolve })
  }
  const old = app.context.searchSessions("ses_old")
  app.run('setQuery("new")')
  finishLookup({ data: session("ses_old") })
  await old
  assert.equal(app.state.searchResults, null)
  assert.equal(app.state.searchAncestors, null)
})

test("searchSessions ignores a stale response", async () => {
  const app = harness()
  const pending = []
  app.context.api = () => new Promise((resolve, reject) => pending.push({ resolve, reject }))
  app.state.query = "q"
  const first = app.run('searchSessions("q")')
  const second = app.run('searchSessions("q")')
  pending[1].resolve({ data: [{ id: "new" }] })
  await second
  pending[0].resolve({ data: [{ id: "old" }] })
  await first
  assert.deepEqual(ids(app.state.searchResults), ["new"])
})

test("searchSessions shows an error only for the current query", async () => {
  for (const change of ["token", "query"]) {
    const app = harness()
    const pending = []
    app.context.api = () => new Promise((resolve, reject) => pending.push({ resolve, reject }))
    app.state.query = "q"
    const first = app.run('searchSessions("q")')
    if (change === "query") app.state.query = "other"
    const second = app.run(`searchSessions("${app.state.query}")`)
    pending[0].reject(new Error("stale failure"))
    await first
    assert.deepEqual(app.calls.toasts, [], change)
    pending[1].reject(new Error("current failure"))
    await second
    assert.deepEqual(app.calls.toasts, [{ message: "current failure", kind: "error" }], change)
  }
})

test("setQuery schedules a search and clears results for an empty value", () => {
  const app = harness()
  app.state.searchResults = [{ id: "stale" }]
  app.run('setQuery("needle")')
  assert.equal(app.state.query, "needle")
  assert.equal(app.state.searchResults, null)
  assert.equal(app.$("#search-clear").hidden, false)
  assert.equal(app.timers.length, 1)
  app.state.searchResults = [{ id: "stale" }]
  app.run('setQuery("")')
  assert.equal(app.state.query, "")
  assert.equal(app.state.searchResults, null)
  assert.equal(app.timers.length, 1)
  assert.ok(app.cleared.includes(app.timers[0].id))
  assert.equal(app.state.searchToken, 1)
  assert.equal(app.$("#search-clear").hidden, true)
})

test("olderHead marks the expanded state and the label", () => {
  const app = harness()
  const closed = app.run("olderHead(1, false)")
  assert.match(closed, /aria-expanded="false"/)
  assert.match(closed, /data-older/)
  assert.match(closed, /title="Show 1 loaded older session"/)
  assert.match(closed, /▸/)
  const open = app.run("olderHead(2, true)")
  assert.match(open, /aria-expanded="true"/)
  assert.match(open, /title="Hide 2 loaded older sessions"/)
  assert.match(open, /▾/)
})

test("renderSessions shows pinned roots, recent and older groups", () => {
  const app = harness()
  app.state.currentId = "recent-1"
  app.state.sessions = [
    session("pinned", { title: "Pinned", time: { created: 5 } }),
    session("recent-1", { title: "Recent One", time: { created: 50 } }),
    session("recent-2", { title: "Recent Two", time: { created: 40 } }),
    session("older-1", { title: "Older One", time: { created: 30 } }),
    session("older-2", { title: "Older Two", time: { created: 20 } }),
  ]
  app.state.pins = new Set(["pinned"])
  app.run("renderSessions()")
  const html = app.$("#session-list").innerHTML
  assert.match(html, /pinned-label[^>]*>pinned</)
  assert.equal((html.match(/data-session="pinned"/g) || []).length, 1)
  const pinnedAt = html.indexOf('data-session="pinned"')
  const recentAt = html.indexOf('data-session="recent-1"')
  const olderAt = html.indexOf("older-head")
  assert.ok(pinnedAt >= 0 && pinnedAt < recentAt, "pinned root comes first")
  assert.ok(recentAt < olderAt, "recent roots come before the older head")
  assert.match(html, /class="older-count">2</)
  assert.match(html, /aria-expanded="false"/)
  assert.doesNotMatch(html, /data-session="older-1"/)
  assert.equal(app.calls.renders, 1)
})

test("renderSessions marks incomplete lists and offers load more in each open group", () => {
  const app = harness()
  app.state.sessions = [session("active")]
  app.state.archivedSessions = [session("old", { time: { archived: 1 } })]
  app.state.olderOpen = true
  app.state.archivedOpen = true
  app.state.sessionPages = { active: { more: true, loading: false }, archived: { more: true, loading: true } }
  app.run("renderSessions()")
  const html = app.$("#session-list").innerHTML
  assert.match(html, /class="older-count">0\+</)
  assert.match(html, /class="older-count">1\+</)
  assert.match(html, /data-load-sessions="active" aria-disabled="false"/)
  assert.match(html, /data-load-sessions="archived" aria-disabled="true"/)
  assert.match(html, /loading…/)
})

test("renderSessions promotes waiting older sessions above pinned and working sessions", () => {
  const app = harness()
  app.state.sessions = [
    session("working", { time: { created: 50 } }),
    session("pinned", { time: { created: 40 } }),
    session("recent", { time: { created: 30 } }),
    session("waiting", { time: { created: 1 } }),
  ]
  app.state.pins.add("pinned")
  app.state.active = new Set(["working", "waiting"])
  app.state.questions.add("waiting")
  app.run("renderSessions()")
  const html = app.$("#session-list").innerHTML
  assert.match(html, /waiting-label[^>]*>needs answer</)
  assert.match(html, /s-question[^>]*>answer needed</)
  assert.ok(html.indexOf('data-session="waiting"') < html.indexOf('data-session="pinned"'))
  assert.equal((html.match(/data-session="waiting"/g) || []).length, 1)
})

test("renderSessions promotes a collapsed parent whose child needs an answer", () => {
  const app = harness()
  app.state.sessions = [session("root"), session("child", { parentID: "root" })]
  app.state.collapsedSessions.add("root")
  app.state.active.add("root")
  app.state.questions.add("child")
  app.run("renderSessions()")
  const html = app.$("#session-list").innerHTML
  assert.match(html, /waiting-label[^>]*>needs answer</)
  assert.match(html, /subagent needs answer/)
  assert.match(html, /s-dot waiting/)
  assert.doesNotMatch(html, /s-dot running/)
  assert.doesNotMatch(html, /data-session="child"/)
})

test("renderSessions keeps pinned sessions above the other search results", () => {
  const app = harness()
  app.state.query = "fix"
  app.state.sessions = [
    session("new", { title: "fix new", time: { created: 30 } }),
    session("pinned", { title: "fix pinned", time: { created: 10 } }),
  ]
  app.state.pins = new Set(["pinned"])
  app.run("renderSessions()")
  const html = app.$("#session-list").innerHTML
  assert.match(html, /pinned-label[^>]*>pinned</)
  const pinnedAt = html.indexOf('data-session="pinned"')
  const newAt = html.indexOf('data-session="new"')
  assert.ok(pinnedAt >= 0 && pinnedAt < newAt, "pinned result comes first")
  assert.equal((html.match(/data-session="pinned"/g) || []).length, 1)
})

test("renderSessions lists archived sessions in their own collapsible group", () => {
  const app = harness()
  app.state.archivedOpen = true
  app.state.sessions = [session("active", { time: { created: 3 } })]
  app.state.archivedSessions = [
    session("archived-root", { title: "Archived root", time: { created: 2, archived: 10 } }),
    session("archived-child", {
      title: "Archived child",
      parentID: "archived-root",
      time: { created: 1, archived: 10 },
    }),
  ]
  app.run("renderSessions()")
  const html = app.$("#session-list").innerHTML
  assert.match(html, /data-archived aria-expanded="true"/)
  assert.match(html, />archived</)
  assert.match(html, /data-session="archived-root"/)
  assert.match(html, /data-session="archived-child"/)
  assert.doesNotMatch(html, /data-older/)
})

test("renderSessions groups an active child under its archived parent", () => {
  const app = harness()
  app.state.archivedOpen = true
  app.state.sessions = [
    session("active-root", { time: { created: 5 } }),
    session("active-child", {
      title: "Active child",
      parentID: "archived-root",
      time: { created: 2 },
    }),
  ]
  app.state.archivedSessions = [
    session("archived-root", { title: "Archived root", time: { created: 4, archived: 10 } }),
  ]
  app.run("renderSessions()")
  const html = app.$("#session-list").innerHTML
  const rootAt = html.indexOf('data-session="active-root"')
  const parentAt = html.indexOf('data-session="archived-root"')
  const childAt = html.indexOf('data-session="active-child"')
  assert.ok(rootAt >= 0 && rootAt < parentAt, "the active root stays in the active list")
  assert.ok(parentAt >= 0 && parentAt < childAt, "the child follows its archived parent")
  assert.match(html, /data-fold="archived-root"/)
  assert.match(html, /1 sub/)
  assert.match(html, /data-archive="active-child"/)
})

test("renderSessions hides sessions with a missing parent", () => {
  const app = harness()
  app.state.archivedOpen = true
  app.state.sessions = [
    session("active", { time: { created: 3 } }),
    session("active-orphan", { parentID: "gone", time: { created: 2 } }),
  ]
  app.state.archivedSessions = [
    session("archived-orphan", { parentID: "gone", time: { created: 1, archived: 10 } }),
  ]
  app.run("renderSessions()")
  const html = app.$("#session-list").innerHTML
  assert.match(html, /data-session="active"/)
  assert.doesNotMatch(html, /active-orphan/)
  assert.doesNotMatch(html, /archived-orphan/)
})

test("renderSessions shows no sessions when only orphans remain", () => {
  const app = harness()
  app.state.sessions = [session("active-orphan", { parentID: "gone" })]
  app.state.archivedSessions = [
    session("archived-orphan", { parentID: "gone", time: { archived: 1 } }),
  ]
  app.run("renderSessions()")
  assert.match(app.$("#session-list").innerHTML, /no sessions/)
})

test("renderSessions keeps an active child in the search results", () => {
  const app = harness()
  app.state.query = "child"
  app.state.sessions = [
    session("active-child", { title: "child", parentID: "archived-root", time: { created: 2 } }),
  ]
  app.state.archivedSessions = [
    session("archived-root", { title: "Archived root", time: { created: 4, archived: 10 } }),
  ]
  app.run("renderSessions()")
  const html = app.$("#session-list").innerHTML
  assert.match(html, /data-session="active-child"/)
  assert.doesNotMatch(html, /data-archived/)
})

test("renderSessions shows older sessions when the group is open", () => {
  const app = harness()
  app.state.olderOpen = true
  app.state.sessions = [
    session("recent-1", { time: { created: 40 } }),
    session("recent-2", { time: { created: 30 } }),
    session("older-1", { time: { created: 20 } }),
  ]
  app.run("renderSessions()")
  const html = app.$("#session-list").innerHTML
  assert.match(html, /aria-expanded="true"/)
  assert.match(html, /data-session="older-1"/)
})

test("renderSessions keeps the focus on the same session row", () => {
  const app = harness()
  const list = app.$("#session-list")
  const oldRow = { dataset: { session: "b" }, closest: () => oldRow }
  const rows = ["a", "b"].map((id) => ({
    dataset: { session: id },
    focus: () => {
      app.state.focused = id
    },
  }))
  list.contains = () => true
  list.querySelectorAll = () => rows
  app.context.document.activeElement = oldRow
  app.state.sessions = [session("a", { time: { created: 1 } }), session("b", { time: { created: 2 } })]
  app.run("renderSessions()")
  assert.equal(app.state.focused, "b")
})

test("renderSessions returns the focus to the list when the row is gone", () => {
  const app = harness()
  const list = app.$("#session-list")
  const oldRow = { dataset: { session: "gone" }, closest: () => oldRow }
  list.contains = () => true
  list.querySelectorAll = () => [
    { dataset: { session: "a" }, focus() {} },
  ]
  list.focus = () => {
    app.state.listFocused = true
  }
  app.context.document.activeElement = oldRow
  app.state.sessions = [session("a")]
  app.run("renderSessions()")
  assert.equal(app.state.listFocused, true)
})

test("renderSessions does not steal the focus from outside the list", () => {
  const app = harness()
  const list = app.$("#session-list")
  list.focus = () => {
    app.state.listFocused = true
  }
  app.context.document.activeElement = { closest: () => null }
  app.state.sessions = [session("a")]
  app.run("renderSessions()")
  assert.equal(app.state.listFocused, undefined)
})

test("renderSessions shows the no sessions and no matches states", () => {
  const app = harness()
  app.run("renderSessions()")
  assert.match(app.$("#session-list").innerHTML, /no sessions/)
  app.state.query = "zzz"
  app.state.sessions = [session("a")]
  app.run("renderSessions()")
  assert.match(app.$("#session-list").innerHTML, /no matches/)
  assert.equal(app.calls.renders, 2)
})

test("recentRootIds skips pinned sessions and stops at the recent limit", () => {
  const app = harness()
  app.state.sessions = [
    session("pinned", { time: { created: 40 } }),
    session("first", { time: { created: 30 } }),
    session("second", { time: { created: 20 } }),
    session("third", { time: { created: 10 } }),
    session("child", { parentID: "first", time: { created: 50 } }),
  ]
  app.state.pins = new Set(["pinned"])
  assert.deepEqual([...app.run("recentRootIds()")], ["first", "second"])
})

test("updateWorkbar lets an open permission or form override active sessions", () => {
  const app = harness()
  app.state.active.add("busy-session")
  for (const question of ["permissions", "forms"]) {
    app.state[question] = [{ id: "open-question" }]
    app.run("updateWorkbar()")
    assert.equal(app.$("#workbar").dataset.state, "waiting", question)
    assert.equal(app.$("#thinkbar").dataset.state, "waiting", question)
    app.state[question] = []
  }
})

test("usageParts shows tones and reset times", () => {
  const app = harness()
  app.state.limits = {
    go: {
      rolling: { percent: 95, limited: false, resetsAt: 1700000000000 },
      weekly: { percent: 10, limited: true },
      monthly: { percent: 70 },
    },
  }
  const html = app.run("usageParts()")
  assert.match(html, /class="usage bad" title="5-hour usage, resets STAMP">5-hour 95%/)
  assert.match(html, /class="usage bad" title="weekly usage">weekly 10%/)
  assert.match(html, /class="usage warn" title="monthly usage">monthly 70%/)
  assert.equal((html.match(/class="sep"/g) || []).length, 2)
})

test("contextPart shows the context meter of the last assistant message", () => {
  const app = harness()
  app.state.messages = [
    {
      type: "assistant",
      tokens: { input: 300, output: 100 },
      model: { id: "old", providerID: "p" },
    },
    {
      type: "assistant",
      tokens: { input: 100, output: 50 },
      model: { id: "m", providerID: "p" },
    },
  ]
  app.state.modelList = [{ id: "m", providerID: "p", limit: { context: 1000 } }]
  const html = app.run("contextPart()")
  assert.match(html, /class="context"/)
  assert.match(html, /150\/1k · 15%/)
})

test("collapsed archived and older headers show hidden working and waiting sessions", () => {
  const app = harness()
  app.state.sessions = [
    session("r1", { time: { created: 50 } }),
    session("r2", { time: { created: 40 } }),
    session("old", { time: { created: 1 } }),
  ]
  app.state.archivedSessions = [session("arch", { time: { created: 2, archived: 9 } })]
  app.state.active = new Set(["arch", "old"])
  app.run("renderSessions()")
  let html = app.$("#session-list").innerHTML
  assert.match(html, /archived-head[\s\S]*?group-dot running/)
  assert.match(html, /data-older[\s\S]*?group-dot running/)
  app.state.questions.add("arch")
  app.run("renderSessions()")
  html = app.$("#session-list").innerHTML
  assert.match(html, /archived-head[\s\S]*?group-dot waiting/)
  app.state.archivedOpen = true
  app.run("renderSessions()")
  const head = app.$("#session-list").innerHTML.match(/<button class="older-head archived-head"[\s\S]*?<\/button>/)[0]
  assert.doesNotMatch(head, /group-dot/, "an open group shows its own rows instead")
  assert.match(app.$("#session-list").innerHTML, /data-session="arch"/)
})
