import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import { escapeHtml, fmtNum, markdown } from "../public/lib.js"

const read = (name) => fs.readFileSync(new URL(`../public/js/parts/${name}`, import.meta.url), "utf8")

function fakeNode(overrides = {}) {
  const node = {
    hidden: true,
    value: "",
    checked: false,
    disabled: false,
    textContent: "",
    innerHTML: "",
    className: "",
    focused: false,
    selected: false,
    selectionStart: 0,
    listeners: {},
    addEventListener(type, callback) {
      this.listeners[type] = callback
    },
    focus() {
      this.focused = true
      if (this.ownerDocument) this.ownerDocument.activeElement = this
    },
    select() {
      this.selected = true
    },
    contains() {
      return false
    },
    querySelector() {
      return null
    },
    querySelectorAll() {
      return []
    },
    insertAdjacentHTML(position, html) {
      if (position === "beforeend") this.innerHTML += html
    },
    ...overrides,
  }
  return node
}

function baseName(value) {
  if (!value) return ""
  const parts = String(value).split("/").filter(Boolean)
  return parts[parts.length - 1] || String(value)
}

function diffHarness(options = {}) {
  const document = { activeElement: null }
  const nodes = new Map()
  const node = (selector) => {
    if (!nodes.has(selector)) {
      const element = fakeNode()
      element.ownerDocument = document
      nodes.set(selector, element)
    }
    return nodes.get(selector)
  }
  const state = {
    currentId: "s1",
    sessions: [{ id: "s1", location: { directory: "/project" } }],
    btwText: "",
    mcp: [],
    ...options.state,
  }
  const calls = {
    api: [],
    toast: [],
    closeAgentMenu: 0,
    refreshSession: [],
    loadLimits: 0,
    sidebars: [],
  }
  const api = options.api ?? (async () => ({}))
  const context = vm.createContext({
    $: node,
    document,
    state,
    esc: escapeHtml,
    markdown,
    fmtNum,
    URLSearchParams,
    api: async (url, requestOptions) => {
      calls.api.push({ url, options: requestOptions })
      return api(url, requestOptions)
    },
    toast(message, kind = "") {
      calls.toast.push({ message, kind })
    },
    vcsBaseLabel: options.vcsBaseLabel ?? (async () => ""),
    closeAgentMenu() {
      calls.closeAgentMenu += 1
    },
    refreshSession(id) {
      calls.refreshSession.push(id)
    },
    loadLimits() {
      calls.loadLimits += 1
    },
    window: { innerWidth: options.narrow ? 600 : 1200 },
    setSidebar(open) {
      calls.sidebars.push(open)
    },
  })
  vm.runInContext(read("10-side-diff-mcp.js"), context)
  return { context, document, node, state, calls, run: (code) => vm.runInContext(code, context) }
}

test("patchHtml removes the headers and classifies the diff lines", () => {
  const app = diffHarness()
  const patch = [
    "diff --git a/x b/x",
    "index 123..456",
    "--- a/x",
    "+++ b/x",
    "@@ -1,2 +1,2 @@",
    " keep <tag> & more",
    "-old <line>",
    "+new & line",
    "=== separator",
    "",
  ].join("\n")
  const html = app.context.patchHtml(patch)
  assert.doesNotMatch(html, /diff --git/)
  assert.doesNotMatch(html, /index 123/)
  assert.doesNotMatch(html, /--- a\/x/)
  assert.doesNotMatch(html, /\+\+\+ b\/x/)
  assert.doesNotMatch(html, /=== separator/)
  assert.match(html, /<div class="diff-line hunk">@@ -1,2 \+1,2 @@<\/div>/)
  assert.match(html, /<div class="diff-line del">-old &lt;line&gt;<\/div>/)
  assert.match(html, /<div class="diff-line add">\+new &amp; line<\/div>/)
  assert.match(html, /<div class="diff-line "> keep &lt;tag&gt; &amp; more<\/div>/)
  assert.match(html, /<div class="diff-line "> <\/div>/)
})

test("openDiff does nothing without a session", async () => {
  const app = diffHarness({ state: { currentId: null } })
  await app.context.openDiff()
  assert.equal(app.calls.api.length, 0)
  assert.equal(app.calls.closeAgentMenu, 0)
  assert.equal(app.node("#diff-wrap").hidden, true)
})

test("openDiff shows no changes without a first message or a file", async () => {
  const noMessage = diffHarness({
    api: async (url) => {
      if (url.includes("order=asc")) return { data: [] }
      if (url.includes("order=desc")) return { data: [{ id: "m1" }] }
      throw new Error(`unexpected ${url}`)
    },
  })
  await noMessage.context.openDiff()
  assert.equal(noMessage.node("#diff-wrap").hidden, false)
  assert.equal(noMessage.node("#diff-list").innerHTML, `<div class="keys-empty">no changes</div>`)
  assert.equal(noMessage.calls.api.length, 2)

  const noFile = diffHarness({
    api: async (url) => {
      if (url.includes("order=asc")) return { data: [{ id: "m1" }] }
      if (url.includes("order=desc")) return { data: [{ id: "m1" }] }
      return { data: [] }
    },
  })
  await noFile.context.openDiff()
  assert.equal(noFile.node("#diff-list").innerHTML, `<div class="keys-empty">no changes</div>`)
})

test("openDiff builds the query, shows the summary and opens up to three files", async () => {
  const issues = "diff --git a/x b/x\nindex 1..2\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new"
  let files = [
    {
      status: "modified",
      file: "src/<x>.js",
      additions: 2,
      deletions: 1,
      patch: issues,
      more: true,
    },
    { status: "added", file: "b.js", additions: 3, deletions: 0, patch: "+b" },
    { status: "deleted", file: "c.js", additions: 1, deletions: 1, patch: "-c" },
  ]
  const app = diffHarness({
    vcsBaseLabel: async () => "main",
    api: async (url) => {
      if (url.includes("order=asc")) return { data: [{ id: "m1" }] }
      if (url.includes("order=desc")) return { data: [{ id: "m9" }] }
      return { data: files }
    },
  })
  await app.context.openDiff()
  const diffCall = app.calls.api.find((call) => call.url.includes("/diff?"))
  const url = new URL(diffCall.url, "http://localhost")
  assert.equal(url.pathname, "/api/session/s1/diff")
  assert.equal(url.searchParams.get("from"), "m1")
  assert.equal(url.searchParams.get("to"), "m9")
  assert.equal(url.searchParams.get("context"), "3")
  assert.equal(app.node("#diff-summary").textContent, "3 files · +6 −2 · main")
  const html = app.node("#diff-list").innerHTML
  assert.equal((html.match(/<details class="diff-file" open>/g) || []).length, 3)
  assert.match(html, /diff-status modified">M</)
  assert.match(html, /src\/&lt;x&gt;\.js/)
  assert.match(html, /… patch truncated/)

  files = [1, 2, 3, 4].map((number) => ({
    status: "modified",
    file: `f${number}.js`,
    additions: 1,
    deletions: 0,
    patch: "+line",
  }))
  await app.context.openDiff()
  assert.doesNotMatch(app.node("#diff-list").innerHTML, /diff-file" open/)
})

test("openDiff omits the last message and uses the singular summary", async () => {
  const app = diffHarness({
    api: async (url) => {
      if (url.includes("order=asc")) return { data: [{ id: "m1" }] }
      if (url.includes("order=desc")) return { data: [{ id: "m1" }] }
      return { data: [{ status: "modified", file: "a.js", additions: 1, deletions: 1, patch: "" }] }
    },
  })
  await app.context.openDiff()
  const diffCall = app.calls.api.find((call) => call.url.includes("/diff?"))
  const url = new URL(diffCall.url, "http://localhost")
  assert.equal(url.searchParams.has("to"), false)
  assert.equal(app.node("#diff-summary").textContent, "1 file · +1 −1")
})

test("openDiff shows an API error in the panel", async () => {
  const app = diffHarness({
    api: async () => {
      throw new Error("api <down>")
    },
  })
  await app.context.openDiff()
  assert.equal(app.node("#diff-wrap").hidden, false)
  assert.equal(app.node("#diff-list").innerHTML, `<div class="keys-empty">api &lt;down&gt;</div>`)
})

test("related changes follow paged subagents and show only completed outside edits", async () => {
  const tool = (name, status, input, metadata = {}) => ({ type: "tool", name, state: { status, input, metadata } })
  const message = (content) => ({ content })
  const app = diffHarness({
    api: async (url) => {
      const request = new URL(url, "http://localhost")
      const parent = request.searchParams.get("parentID")
      const cursor = request.searchParams.get("cursor")
      if (request.pathname === "/api/session") {
        if (parent === "s1" && !cursor) return { data: [], cursor: { next: "next child" } }
        if (parent === "s1") return { data: [
          { id: "child", parentID: "s1", location: { directory: "/project" } },
          { id: "fork", parentID: "s1", fork: { sessionID: "s1" }, location: { directory: "/project" } },
        ] }
        if (parent === "child") return { data: [{ id: "grandchild", parentID: "child", location: { directory: "/other" } }] }
        return { data: [] }
      }
      if (request.pathname.endsWith("/s1/message") && !cursor) return {
        data: [message([
          tool("edit", "completed", { path: "../shared/<x>.js" }, { files: [{ file: "../shared/<x>.js", patch: "@@ -1 +1 @@\n-old\n+new" }] }),
          tool("edit", "error", { path: "/other/failed" }),
          tool("read", "completed", { path: "/other/read" }),
          tool("write", "completed", { path: "/project/in.js" }),
        ])], cursor: { next: "older" },
      }
      if (request.pathname.endsWith("/s1/message")) return { data: [message([tool("write", "completed", { path: "/project-sibling/old" })])] }
      if (request.pathname.endsWith("/child/message")) return { data: [message([tool("edit", "completed", { path: "/shared/<x>.js" })])] }
      if (request.pathname.endsWith("/grandchild/message")) return { data: [message([tool("edit", "completed", {}, { files: [{ file: "deep.js", oldText: "<old>", newText: "new" }] })])] }
      throw new Error(`unexpected ${url}`)
    },
  })
  await app.context.openRelatedDiff()
  const html = app.node("#diff-list").innerHTML
  assert.equal(app.node("#diff-summary").textContent, "3 files")
  assert.match(html, /\/shared\/&lt;x&gt;\.js/)
  assert.match(html, /2 edits/)
  assert.match(html, /subagent edit/)
  assert.match(html, /diff not recorded/)
  assert.match(html, /−&lt;old&gt;/)
  assert.match(html, /\/other\/deep\.js/)
  assert.match(html, /\/project-sibling\/old/)
  assert.doesNotMatch(html, /\/other\/failed|\/other\/read|\/project\/in\.js/)
  assert.ok(app.calls.api.some((call) => call.url.includes("parentID=s1") && call.url.includes("cursor=next+child")))
  assert.ok(app.calls.api.some((call) => call.url.includes("cursor=older") && !call.url.includes("order=")))
  assert.ok(!app.calls.api.some((call) => call.url.includes("/fork/message")))
})

test("related changes resolve relative edits against the directory at the time of each edit", () => {
  const app = diffHarness()
  const tool = (path) => ({ type: "tool", name: "edit", state: { status: "completed", input: { path } } })
  const messages = [
    { content: [tool("inside.js")] },
    { type: "location-switched", location: { directory: "/project" }, previous: { location: { directory: "/old" } } },
    { content: [tool("before.js")] },
  ]
  const result = app.context.relatedEdits(messages, "/project", "/project", "s1")
  assert.deepEqual(Array.from(result.edits, (edit) => edit.file), ["/old/before.js"])
  assert.equal(result.incomplete, false)
  messages[1].previous = null
  assert.equal(app.context.relatedEdits(messages, "/project", "/project", "s1").incomplete, true)
})

test("related changes report partial failures and reject repeated cursors", async () => {
  const app = diffHarness({ api: async (url) => url.startsWith("/api/session?")
    ? { data: [], cursor: { next: "same" } }
    : { data: [{ content: [{ type: "tool", name: "write", state: { status: "completed", input: { path: "/outside/a" } } }] }] } })
  await app.context.openRelatedDiff()
  assert.equal(app.node("#diff-summary").textContent, "1 file · incomplete")
  assert.match(app.node("#diff-list").innerHTML, /Some session records could not be loaded/)
  assert.match(app.node("#diff-list").innerHTML, /\/outside\/a/)
})

test("switching diff views ignores an older response", async () => {
  let finish
  const app = diffHarness({ api: async (url) => {
    if (url.startsWith("/api/session?")) return new Promise((resolve) => { finish = resolve })
    if (url.includes("order=asc")) return { data: [] }
    if (url.includes("order=desc")) return { data: [] }
    throw new Error(`unexpected ${url}`)
  } })
  const related = app.context.openRelatedDiff()
  await app.context.openDiff()
  finish({ data: [] })
  await related
  assert.equal(app.node("#diff-title").textContent, "changes")
  assert.equal(app.node("#diff-list").innerHTML, `<div class="keys-empty">no changes</div>`)
})

test("renderMcp hides the button and menu for an empty list", () => {
  const app = diffHarness()
  app.node("#mcp-btn").hidden = false
  app.node("#mcp-menu").hidden = false
  app.context.renderMcp()
  assert.equal(app.node("#mcp-btn").hidden, true)
  assert.equal(app.node("#mcp-menu").hidden, true)
})

test("renderMcp shows the connected count, the bad class and escaped text", () => {
  const app = diffHarness({
    state: {
      mcp: [
        { name: "one", status: { status: "connected" } },
        { title: "Two <&>", status: { status: "failed", error: "boom <x>" } },
        { name: "three", status: { status: "needs_auth" } },
        { name: "four" },
      ],
    },
  })
  app.context.renderMcp()
  assert.equal(app.node("#mcp-btn").textContent, "mcp 1/4")
  assert.equal(app.node("#mcp-btn").className, "mcp-btn bad")
  assert.equal(app.node("#mcp-btn").hidden, false)
  const html = app.node("#mcp-menu").innerHTML
  assert.match(html, /mcp-dot connected/)
  assert.match(html, /mcp-name">Two &lt;&amp;&gt;</)
  assert.match(html, /mcp-name">three</)
  assert.match(html, /mcp-status">needs auth</)
  assert.match(html, /mcp-error">boom &lt;x&gt;</)
})

test("renderMcp uses the ok class when every server is connected", () => {
  const app = diffHarness({
    state: {
      mcp: [
        { name: "one", status: { status: "connected" } },
        { name: "two", status: { status: "connected" } },
      ],
    },
  })
  app.context.renderMcp()
  assert.equal(app.node("#mcp-btn").textContent, "mcp 2/2")
  assert.equal(app.node("#mcp-btn").className, "mcp-btn ok")
})

test("openMcpMenu needs a server and opens the menu on a narrow screen", () => {
  const empty = diffHarness()
  empty.node("#mcp-menu").hidden = true
  empty.context.openMcpMenu()
  assert.deepEqual(empty.calls.toast, [{ message: "No MCP servers", kind: "" }])
  assert.equal(empty.node("#mcp-menu").hidden, true)

  const narrow = diffHarness({ narrow: true, state: { mcp: [{ name: "one" }] } })
  narrow.context.openMcpMenu()
  assert.deepEqual(narrow.calls.sidebars, [true])
  assert.equal(narrow.node("#mcp-menu").hidden, false)

  const wide = diffHarness({ state: { mcp: [{ name: "one" }] } })
  wide.context.openMcpMenu()
  assert.deepEqual(wide.calls.sidebars, [])
  assert.equal(wide.node("#mcp-menu").hidden, false)
})

test("askSideQuestion guards a missing session and empty text", async () => {
  const noSession = diffHarness({ state: { currentId: null } })
  await noSession.context.askSideQuestion("why?")
  assert.deepEqual(noSession.calls.toast, [{ message: "Select a session first.", kind: "error" }])
  assert.equal(noSession.calls.api.length, 0)

  const empty = diffHarness()
  await empty.context.askSideQuestion("   ")
  assert.deepEqual(empty.calls.toast, [{ message: "Type a question after /btw.", kind: "error" }])
  assert.equal(empty.calls.api.length, 0)
})

test("askSideQuestion renders markdown, usage and cost on success", async () => {
  const app = diffHarness({
    state: { btwText: "stale" },
    api: async () => ({
      data: { text: "**bold**", tokens: { input: 1000, output: 200 }, cost: 0.5 },
    }),
  })
  await app.context.askSideQuestion("  explain & <x>?  ")
  assert.equal(app.node("#btw-question").textContent, "explain & <x>?")
  assert.equal(app.node("#btw-wrap").hidden, false)
  assert.equal(app.node("#btw-copy").disabled, false)
  assert.equal(app.state.btwText, "**bold**")
  assert.match(app.node("#btw-body").innerHTML, /<div class="md"><p><strong>bold<\/strong><\/p><\/div>/)
  assert.match(app.node("#btw-body").innerHTML, /<div class="btw-meta">1\.2k tok · \$0\.500<\/div>/)
  assert.deepEqual(app.calls.refreshSession, ["s1"])
  assert.equal(app.calls.loadLimits, 1)
  assert.equal(app.calls.api[0].url, "/api/session/s1/generate")
  assert.deepEqual(JSON.parse(app.calls.api[0].options.body), { prompt: "explain & <x>?" })
})

test("askSideQuestion shows an escaped error", async () => {
  const app = diffHarness({
    api: async () => {
      throw new Error("side <down>")
    },
  })
  await app.context.askSideQuestion("why?")
  assert.equal(app.node("#btw-wrap").hidden, false)
  assert.equal(app.node("#btw-body").innerHTML, `<div class="keys-empty">side &lt;down&gt;</div>`)
  assert.equal(app.node("#btw-copy").disabled, true)
  assert.equal(app.state.btwText, "")
})

function workspaceHarness(options = {}) {
  const document = { activeElement: null }
  const nodes = new Map()
  const node = (selector) => {
    if (!nodes.has(selector)) {
      const element = fakeNode()
      element.ownerDocument = document
      if (selector === "#session-dir") element.hidden = false
      if (selector === "#dir-pick") element.textContent = "browse…"
      nodes.set(selector, element)
    }
    return nodes.get(selector)
  }
  const state = {
    currentId: "s1",
    sessions: [{ id: "s1", location: { directory: "/project" } }],
    recentDirs: [],
    ...options.state,
  }
  const calls = {
    api: [],
    toast: [],
    rememberDir: [],
    loadSessions: [],
    createSession: [],
    loadCommands: [],
    loadSkills: [],
    loadAgents: [],
    loadVcs: 0,
    loadMcp: 0,
    loadWorktrees: 0,
    renderWorktrees: 0,
    updateHeader: 0,
    scheduleReload: [],
    sequence: [],
  }
  let menuItems = []
  const record = (name, value) => {
    calls.sequence.push(value === undefined ? name : [name, value])
  }
  const api = options.api ?? (async () => ({}))
  const context = vm.createContext({
    $: node,
    document,
    state,
    esc: escapeHtml,
    baseName,
    menuButtons: () => menuItems,
    api: async (url, requestOptions) => {
      calls.api.push({ url, options: requestOptions })
      return api(url, requestOptions)
    },
    toast(message, kind = "") {
      calls.toast.push({ message, kind })
      record("toast", message)
    },
    focusPrompt() {},
    rememberDir(directory) {
      calls.rememberDir.push(directory)
      record("rememberDir", directory)
    },
    async createSession(directory) {
      calls.createSession.push(directory)
      record("createSession", directory)
      if (options.createSession) return options.createSession(directory)
      state.currentId = "s2"
      state.sessions.push({ id: "s2", location: { directory } })
      return "s2"
    },
    async loadSessions(show) {
      calls.loadSessions.push(show)
      record("loadSessions", show)
    },
    async loadCommands(directory) {
      calls.loadCommands.push(directory)
      record("loadCommands", directory)
    },
    async loadSkills(directory) {
      calls.loadSkills.push(directory)
      record("loadSkills", directory)
    },
    async loadAgents(directory) {
      calls.loadAgents.push(directory)
      record("loadAgents", directory)
    },
    async loadVcs() {
      calls.loadVcs += 1
      record("loadVcs")
    },
    loadMcp() {
      calls.loadMcp += 1
      record("loadMcp")
    },
    loadWorktrees() {
      calls.loadWorktrees += 1
      record("loadWorktrees")
    },
    renderWorktrees() {
      calls.renderWorktrees += 1
      record("renderWorktrees")
    },
    updateHeader() {
      calls.updateHeader += 1
      record("updateHeader")
    },
    scheduleReload(delay) {
      calls.scheduleReload.push(delay)
      record("scheduleReload", delay)
    },
  })
  vm.runInContext(read("13-workspace.js"), context)
  return {
    context,
    document,
    node,
    state,
    calls,
    run: (code) => vm.runInContext(code, context),
    setMenuItems(items) {
      menuItems = items
    },
  }
}

function edit(app, value) {
  app.run("dirEditing = true")
  app.node("#dir-input").value = value
}

test("applyDirEdit stops without an edit, a session, input or a change", async () => {
  const app = workspaceHarness()
  await app.context.applyDirEdit()
  assert.equal(app.calls.api.length, 0)

  app.state.currentId = null
  edit(app, "/next")
  await app.context.applyDirEdit()
  assert.equal(app.calls.api.length, 0)
  assert.equal(app.run("dirEditing"), false)
  assert.equal(app.node("#dir-input").hidden, true)
  assert.equal(app.node("#session-dir").hidden, false)

  app.state.currentId = "s1"
  edit(app, "   ")
  await app.context.applyDirEdit()
  assert.equal(app.calls.api.length, 0)
  assert.equal(app.run("dirEditing"), false)

  edit(app, "/project")
  await app.context.applyDirEdit()
  assert.equal(app.calls.api.length, 0)
  assert.deepEqual(app.calls.createSession, [])
  assert.equal(app.run("dirEditing"), false)
})

test("applyDirEdit rejects a relative path without an API call", async () => {
  const app = workspaceHarness()
  edit(app, "relative/dir")
  await app.context.applyDirEdit()
  assert.equal(app.calls.api.length, 0)
  assert.deepEqual(app.calls.toast, [{ message: "Use an absolute path", kind: "error" }])
  assert.equal(app.node("#dir-input").focused, true)
  assert.equal(app.run("dirEditing"), true)
  assert.equal(app.run("dirBusy"), false)
  assert.equal(app.node("#dir-input").disabled, false)
})

test("applyDirEdit starts a fresh session and refreshes every directory view", async () => {
  const app = workspaceHarness()
  edit(app, "  /new/dir  ")
  app.node("#dir-input").hidden = false
  app.node("#dir-menu").hidden = false
  await app.context.applyDirEdit()
  assert.equal(app.calls.api.length, 0)
  assert.deepEqual(app.calls.createSession, ["/new/dir"])
  assert.equal(app.state.currentId, "s2")
  assert.equal(app.state.sessions[0].location.directory, "/project")
  assert.deepEqual(app.calls.loadCommands, ["/new/dir"])
  assert.deepEqual(app.calls.loadSkills, ["/new/dir"])
  assert.deepEqual(app.calls.loadAgents, ["/new/dir"])
  assert.equal(app.calls.loadVcs, 1)
  assert.equal(app.calls.loadMcp, 1)
  assert.equal(app.calls.loadWorktrees, 1)
  assert.equal(app.calls.updateHeader, 1)
  assert.deepEqual(app.calls.scheduleReload, [120])
  assert.deepEqual(app.calls.toast, [{ message: "Working directory: /new/dir", kind: "" }])
  assert.deepEqual(app.calls.sequence, [
    ["createSession", "/new/dir"],
    ["loadCommands", "/new/dir"],
    ["loadSkills", "/new/dir"],
    ["loadAgents", "/new/dir"],
    "loadVcs",
    "loadMcp",
    "loadWorktrees",
    "updateHeader",
    ["scheduleReload", 120],
    ["toast", "Working directory: /new/dir"],
  ])
  assert.equal(app.node("#dir-input").hidden, true)
  assert.equal(app.node("#session-dir").hidden, false)
  assert.equal(app.node("#dir-menu").hidden, true)
  assert.equal(app.run("dirEditing"), false)
  assert.equal(app.run("dirBusy"), false)
  assert.equal(app.node("#dir-input").disabled, false)
})

test("applyDirEdit reports a failure and re-enables the input", async () => {
  const app = workspaceHarness({
    createSession: async () => {
      throw new Error("create failed")
    },
  })
  edit(app, "/bad")
  app.node("#dir-input").hidden = false
  await app.context.applyDirEdit()
  assert.deepEqual(app.calls.toast, [{ message: "create failed", kind: "error" }])
  assert.equal(app.node("#dir-input").focused, true)
  assert.equal(app.node("#dir-input").disabled, false)
  assert.equal(app.run("dirBusy"), false)
  assert.equal(app.run("dirEditing"), true)
  assert.equal(app.node("#dir-input").hidden, false)
})

test("pickDirectory guards a missing session and a busy editor", async () => {
  const app = workspaceHarness()
  app.state.currentId = null
  await app.context.pickDirectory()
  assert.equal(app.calls.api.length, 0)
  assert.equal(app.node("#dir-pick").disabled, false)
  assert.equal(app.node("#dir-pick").textContent, "browse…")

  app.state.currentId = "s1"
  app.run("dirBusy = true")
  await app.context.pickDirectory()
  assert.equal(app.calls.api.length, 0)

  app.run("dirBusy = false")
  app.run("dirPicking = true")
  await app.context.pickDirectory()
  assert.equal(app.calls.api.length, 0)
})

test("pickDirectory closes the editor without creating a session when the path does not change", async () => {
  const app = workspaceHarness({
    api: async (url) => (url === "/picker/directory" ? { data: { directory: "/project" } } : {}),
  })
  edit(app, "/other")
  await app.context.pickDirectory()
  assert.equal(app.calls.api.length, 1)
  assert.deepEqual(app.calls.createSession, [])
  assert.equal(app.run("dirEditing"), false)
  assert.equal(app.node("#dir-input").hidden, true)
})

test("handleDirInputBlur keeps the editor open while a pick or a move is active", () => {
  const app = workspaceHarness()
  edit(app, "/project")
  app.run("dirPicking = true")
  app.context.handleDirInputBlur({ relatedTarget: null })
  assert.equal(app.run("dirEditing"), true)

  app.run("dirPicking = false")
  app.run("dirBusy = true")
  app.context.handleDirInputBlur({ relatedTarget: null })
  assert.equal(app.run("dirEditing"), true)

  app.run("dirBusy = false")
  app.context.handleDirInputBlur({ relatedTarget: null })
  assert.equal(app.run("dirEditing"), false)
})

test("handleDirInputBlur keeps the editor open for focus inside the directory menu", () => {
  const app = workspaceHarness()
  edit(app, "/project")
  const menuItem = {
    closest(selector) {
      return selector === "#dir-menu" ? this : null
    },
  }
  app.context.handleDirInputBlur({ relatedTarget: menuItem })
  assert.equal(app.run("dirEditing"), true)

  const dirWrap = {
    closest(selector) {
      return selector === ".dir-wrap" ? this : null
    },
  }
  app.context.handleDirInputBlur({ relatedTarget: dirWrap })
  assert.equal(app.run("dirEditing"), true)

  const elsewhere = { closest: () => null }
  app.context.handleDirInputBlur({ relatedTarget: elsewhere })
  assert.equal(app.run("dirEditing"), false)
})

test("pickDirectory disables the button and applies the returned directory", async () => {
  const snapshots = []
  const app = workspaceHarness({
    api: async (url) => {
      if (url === "/picker/directory") {
        snapshots.push({
          disabled: app.node("#dir-pick").disabled,
          text: app.node("#dir-pick").textContent,
        })
        return { data: { directory: "/picked" } }
      }
      return {}
    },
  })
  edit(app, "/project")
  await app.context.pickDirectory()
  assert.deepEqual(snapshots, [{ disabled: true, text: "opening…" }])
  assert.equal(app.node("#dir-input").value, "/picked")
  assert.deepEqual(app.calls.createSession, ["/picked"])
  assert.equal(app.state.currentId, "s2")
  assert.equal(app.state.sessions[0].location.directory, "/project")
  assert.equal(app.node("#dir-pick").disabled, false)
  assert.equal(app.node("#dir-pick").textContent, "browse…")
  assert.equal(app.run("dirEditing"), false)
})

test("pickDirectory ignores a cancel and resets the button", async () => {
  const app = workspaceHarness({
    api: async () => ({ data: {} }),
  })
  edit(app, "/keep")
  await app.context.pickDirectory()
  assert.equal(app.node("#dir-input").value, "/keep")
  assert.equal(app.calls.api.length, 1)
  assert.equal(app.node("#dir-pick").disabled, false)
  assert.equal(app.node("#dir-pick").textContent, "browse…")
})

test("pickDirectory applies the picked directory after the editor closed during the dialog", async () => {
  let respond
  const app = workspaceHarness({
    api: async (url) => {
      if (url === "/picker/directory") {
        await new Promise((resolve) => {
          respond = resolve
        })
        return { data: { directory: "/picked" } }
      }
      return {}
    },
  })
  edit(app, "/project")
  const pending = app.context.pickDirectory()
  app.context.stopDirEdit()
  respond()
  await pending
  assert.equal(app.node("#dir-input").value, "/picked")
  assert.deepEqual(app.calls.createSession, ["/picked"])
  assert.equal(app.state.currentId, "s2")
  assert.equal(app.state.sessions[0].location.directory, "/project")
  assert.equal(app.run("dirPicking"), false)
  assert.equal(app.run("dirBusy"), false)
})

test("pickDirectory shows an error and resets the button", async () => {
  const app = workspaceHarness({
    api: async () => {
      throw new Error("picker failed")
    },
  })
  await app.context.pickDirectory()
  assert.deepEqual(app.calls.toast, [{ message: "picker failed", kind: "error" }])
  assert.equal(app.node("#dir-pick").disabled, false)
  assert.equal(app.node("#dir-pick").textContent, "browse…")
})

test("startDirEdit guards and fills the input, stopDirEdit hides it", () => {
  const app = workspaceHarness()
  app.state.currentId = null
  app.context.startDirEdit()
  assert.equal(app.node("#dir-input").hidden, true)
  assert.equal(app.run("dirEditing"), false)

  app.state.currentId = "s1"
  app.run("dirBusy = true")
  app.context.startDirEdit()
  assert.equal(app.node("#dir-input").hidden, true)
  app.run("dirBusy = false")

  app.run("dirEditing = true")
  app.node("#dir-input").value = "/keep"
  app.context.startDirEdit()
  assert.equal(app.node("#dir-input").value, "/keep")
  assert.equal(app.node("#dir-input").focused, true)
  assert.equal(app.node("#dir-input").selected, false)
  assert.equal(app.calls.loadWorktrees, 0)
  app.run("dirEditing = false")

  app.node("#dir-input").value = ""
  app.node("#dir-input").hidden = true
  app.node("#session-dir").hidden = false
  app.node("#dir-menu").hidden = true
  app.context.startDirEdit()
  assert.equal(app.node("#dir-input").value, "/project")
  assert.equal(app.node("#dir-input").hidden, false)
  assert.equal(app.node("#session-dir").hidden, true)
  assert.equal(app.node("#dir-input").focused, true)
  assert.equal(app.node("#dir-input").selected, true)
  assert.equal(app.run("dirEditing"), true)
  assert.equal(app.calls.renderWorktrees, 1)
  assert.equal(app.calls.loadWorktrees, 1)

  app.node("#dir-menu").hidden = false
  app.context.stopDirEdit()
  assert.equal(app.node("#dir-input").hidden, true)
  assert.equal(app.node("#session-dir").hidden, false)
  assert.equal(app.node("#dir-menu").hidden, true)
  assert.equal(app.run("dirEditing"), false)

  app.node("#dir-input").hidden = false
  app.context.stopDirEdit()
  assert.equal(app.node("#dir-input").hidden, false)
})

test("focusDirMenuItem wraps both ways and starts at an end", () => {
  const app = workspaceHarness()
  const items = [fakeNode(), fakeNode(), fakeNode()]
  for (const item of items) item.ownerDocument = app.document
  app.setMenuItems(items)
  app.document.activeElement = items[0]

  app.context.focusDirMenuItem(1)
  assert.equal(app.document.activeElement, items[1])
  app.context.focusDirMenuItem(-1)
  assert.equal(app.document.activeElement, items[0])
  app.context.focusDirMenuItem(-1)
  assert.equal(app.document.activeElement, items[2])
  app.context.focusDirMenuItem(1)
  assert.equal(app.document.activeElement, items[0])

  app.document.activeElement = null
  app.context.focusDirMenuItem(1)
  assert.equal(app.document.activeElement, items[0])
  app.document.activeElement = null
  app.context.focusDirMenuItem(-1)
  assert.equal(app.document.activeElement, items[2])

  app.setMenuItems([])
  app.document.activeElement = null
  app.context.focusDirMenuItem(1)
  assert.equal(app.document.activeElement, null)
})

test("renderDirMenu filters the current directory and escapes names and paths", () => {
  const app = workspaceHarness({
    state: {
      sessions: [{ id: "s1", location: { directory: "/project/current" } }],
      recentDirs: ["/project/current", "/project/<odd>", "/other & dir"],
    },
  })
  app.context.renderDirMenu()
  const html = app.node("#dir-list").innerHTML
  assert.doesNotMatch(html, /\/project\/current/)
  assert.match(html, /data-dir="\/project\/&lt;odd&gt;"/)
  assert.match(html, /title="\/project\/&lt;odd&gt;"/)
  assert.match(html, /dir-item-name">&lt;odd&gt;<\/span>/)
  assert.match(html, /data-dir="\/other &amp; dir"/)
  assert.equal(app.node("#dir-label").hidden, false)
  assert.equal(app.node("#dir-menu").hidden, false)
  assert.equal(app.calls.renderWorktrees, 1)
})

test("renderDirMenu hides the label for an empty recent list", () => {
  const app = workspaceHarness({
    state: {
      sessions: [{ id: "s1", location: { directory: "/project/current" } }],
      recentDirs: ["/project/current"],
    },
  })
  app.node("#dir-list").innerHTML = "stale"
  app.context.renderDirMenu()
  assert.equal(app.node("#dir-label").hidden, true)
  assert.equal(app.node("#dir-list").innerHTML, "")
  assert.equal(app.node("#dir-menu").hidden, false)
  assert.equal(app.calls.renderWorktrees, 1)
})
