import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import {
  escapeHtml as esc,
  fmtNum,
  formatDuration,
  fullStamp,
  imageTag,
  markdown,
  mediaUrl,
  runBlockedReason,
  stamp,
  titleCase,
} from "../public/lib.js"

const source = fs.readFileSync(new URL("../public/js/parts/02-timeline.js", import.meta.url), "utf8")
const wiring = fs.readFileSync(new URL("../public/js/parts/14-wiring.js", import.meta.url), "utf8")

function harness({ messages = [], edit = null, busy = false, expanded = [], closed = [], heights = {} } = {}) {
  const nodes = new Map()
  const $ = (selector) => {
    if (!nodes.has(selector)) {
      nodes.set(selector, {
        hidden: true,
        value: "",
        innerHTML: "",
        textContent: "",
        className: "",
        scrollTop: 0,
        scrollHeight: 0,
        clientHeight: 0,
        classList: { add() {}, remove() {}, contains: () => false },
        addEventListener() {},
        querySelector: () => null,
        querySelectorAll: () => [],
        focus() {},
      })
    }
    return nodes.get(selector)
  }
  const state = {
    messages,
    edit,
    busy,
    models: new Map([["openai/gpt-5", "GPT-5"]]),
    expanded: new Set(expanded),
    closed: new Set(closed),
    rowHeights: new Map(Object.entries(heights)),
    loadingOlder: false,
  }
  const context = vm.createContext({
    state,
    $,
    esc,
    fmtNum,
    formatDuration,
    fullStamp,
    imageTag,
    markdown,
    mediaUrl,
    runBlockedReason,
    stamp,
    titleCase,
    modelName(model) {
      if (!model) return ""
      const key = `${model.providerID}/${model.id}`
      return state.models.get(key) || key
    },
    setTimeout,
    clearTimeout,
  })
  vm.runInContext(source, context)
  return { context, state, $ }
}

const plain = (value) => JSON.parse(JSON.stringify(value))

test("a queued bottom scroll stays in follow mode when an image expands", () => {
  const app = harness()
  const timeline = app.$("#timeline")
  timeline.clientHeight = 400
  timeline.scrollHeight = 1000
  let scrollTop = 0
  Object.defineProperty(timeline, "scrollTop", {
    get: () => scrollTop,
    set: (value) => { scrollTop = Math.min(value, timeline.scrollHeight - timeline.clientHeight) },
  })
  let onLoad
  timeline.addEventListener = (type, listener) => { if (type === "load") onLoad = listener }
  app.context.HTMLImageElement = class HTMLImageElement {}
  const start = wiring.indexOf('  $("#timeline").addEventListener(\n    "load",')
  const end = wiring.indexOf('\n\n  $("#lightbox")', start)
  assert.ok(start !== -1 && end !== -1)
  vm.runInContext(wiring.slice(start, end), app.context)

  app.state.stick = true
  app.context.scrollBottom()
  timeline.scrollHeight += 600
  app.context.updateTimelineStick()
  assert.equal(app.state.stick, true)
  onLoad({ target: new app.context.HTMLImageElement() })
  assert.equal(timeline.scrollTop, 1200)

  timeline.scrollTop = 500
  app.context.updateTimelineStick()
  timeline.scrollHeight += 600
  onLoad({ target: new app.context.HTMLImageElement() })
  assert.equal(timeline.scrollTop, 500, "image loads do not move a user who scrolled up")
})

test("a manual scroll away cancels follow even when a bottom scroll is queued", () => {
  const app = harness()
  const timeline = app.$("#timeline")
  timeline.clientHeight = 400
  timeline.scrollHeight = 1000
  app.state.stick = true
  app.context.scrollBottom()
  timeline.scrollTop = 300
  timeline.scrollHeight += 600

  app.context.updateTimelineStick()
  assert.equal(app.state.stick, false)
  timeline.scrollTop = 1150
  app.context.updateTimelineStick()
  assert.equal(app.state.stick, true)
})

test("rendering near the bottom enables follow for later image loads", () => {
  const app = harness()
  const timeline = app.$("#timeline")
  timeline.clientHeight = 400
  timeline.scrollHeight = 1000
  timeline.scrollTop = 550
  app.state.stick = false
  app.context.paintTimelineAtBottom = () => {}
  app.context.renderJump = () => {}
  app.context.renderTodos = () => {}

  app.context.renderTimeline()
  assert.equal(app.state.stick, true)
})

/* --------------------------------- renderUser -------------------------------- */

test("renderUser escapes the message id and text and shows the edit and fork buttons", () => {
  const app = harness()
  const message = { id: 'm"<&1', type: "user", text: 'say "hi" & <bye>' }
  app.state.messages = [message]
  const html = app.context.renderUser(message)
  assert.match(html, /<article class="msg user" data-id="m&quot;&lt;&amp;1">/)
  assert.match(html, /data-edit="m&quot;&lt;&amp;1"/)
  assert.match(html, /data-fork="m&quot;&lt;&amp;1"/)
  assert.match(html, /<div class="msg-text">say &quot;hi&quot; &amp; &lt;bye&gt;<\/div>/)
})

test("renderUser hides the edit controls and renders the edit form while editing", () => {
  const app = harness()
  const message = { id: "m1", type: "user", text: "old" }
  app.state.messages = [message]
  app.state.edit = { messageID: "m1", text: 'new "text"', files: [] }
  const html = app.context.renderUser(message)
  assert.doesNotMatch(html, /data-edit=/)
  assert.doesNotMatch(html, /data-fork=/)
  assert.match(html, /class="msg-edit-text"[^>]*>new &quot;text&quot;<\/textarea>/)
  assert.match(html, /data-edit-run\s+title="Reset the history to this point and run the prompt">run<\/button>/)
})

test("renderUser disables the edit run button while the session is busy", () => {
  const app = harness()
  const message = { id: "m1", type: "user", text: "old" }
  app.state.messages = [message]
  app.state.edit = { messageID: "m1", text: "new", files: [] }
  app.state.busy = true
  const html = app.context.renderUser(message)
  assert.match(html, /data-edit-run disabled/)
  assert.match(html, /title="The session is busy\. Wait for the reply to finish\."/)
})

/* ------------------------------- attachmentHtml ------------------------------ */

test("attachmentHtml renders an inline image with an escaped caption", () => {
  const app = harness()
  const html = app.context.attachmentHtml({ mime: "image/png", data: "AAAA", name: 'a"<.png' })
  assert.equal(html, imageTag("data:image/png;base64,AAAA", 'a"<.png'))
  assert.match(html, /alt="a&quot;&lt;\.png"/)
})

test("attachmentHtml renders a file URI image through the media endpoint", () => {
  const app = harness()
  const html = app.context.attachmentHtml({ mime: "image/jpeg", uri: "file:///tmp/a b.jpg", name: "pic" })
  assert.match(html, /<img src="\/file\?uri=file%3A%2F%2F%2Ftmp%2Fa%20b\.jpg"/)
  assert.match(html, /<figcaption>pic<\/figcaption>/)
})

test("attachmentHtml renders a file chip with an escaped name", () => {
  const app = harness()
  const html = app.context.attachmentHtml({ mime: "application/pdf", name: 'notes "<1>".pdf', uri: "file:///doc" })
  assert.equal(html, '<span class="file-chip">notes &quot;&lt;1&gt;&quot;.pdf</span>')
})

/* ---------------------------------- errorText --------------------------------- */

test("errorText reads a string, a message, a name, a generic object and null", () => {
  const app = harness()
  const errorText = app.context.errorText
  assert.equal(errorText("plain error"), "plain error")
  assert.equal(errorText({ message: "with message", name: "Ignored" }), "with message")
  assert.equal(errorText({ name: "TypeError" }), "TypeError")
  const generic = { code: 7, detail: "<x>" }
  assert.equal(errorText(generic), JSON.stringify(generic, null, 2))
  assert.equal(errorText(null), "unknown error")
})

/* --------------------------------- contentHtml -------------------------------- */

test("contentHtml renders text with escaped server text", () => {
  const app = harness()
  const html = app.context.contentHtml([{ type: "text", text: "<b>hi</b> & bye" }])
  assert.equal(html, "<pre>&lt;b&gt;hi&lt;/b&gt; &amp; bye</pre>")
})

test("contentHtml renders image files and non-image file chips", () => {
  const app = harness()
  const html = app.context.contentHtml([
    { type: "file", uri: "file:///tmp/a.png", mime: "image/png", name: 'a"<.png' },
    { type: "file", uri: "file:///doc.pdf", mime: "application/pdf", name: "doc <1>.pdf" },
  ])
  assert.match(html, /<img src="\/file\?uri=file%3A%2F%2F%2Ftmp%2Fa\.png" alt="a&quot;&lt;\.png"/)
  assert.match(html, /<span class="file-chip">doc &lt;1&gt;\.pdf<\/span>/)
  assert.doesNotMatch(html, /doc &lt;1&gt;\.pdf.*<img/)
})

test("contentHtml renders unknown parts as escaped JSON and ignores null parts", () => {
  const app = harness()
  const item = { type: "widget", label: "<x>" }
  assert.equal(app.context.contentHtml([item]), `<pre>${esc(JSON.stringify(item, null, 2))}</pre>`)
  assert.equal(app.context.contentHtml([null, undefined]), "")
  assert.equal(app.context.contentHtml(null), "")
})

test("contentHtml leaves image files out of the collapsible body", () => {
  const app = harness()
  const html = app.context.contentHtml(
    [
      { type: "text", text: "done" },
      { type: "file", uri: "file:///tmp/a.png", mime: "image/png", name: "a.png" },
      { type: "file", uri: "file:///doc.pdf", mime: "application/pdf", name: "doc.pdf" },
    ],
    { includeImages: false },
  )
  assert.doesNotMatch(html, /<img/)
  assert.match(html, /<pre>done<\/pre>/)
  assert.match(html, /<span class="file-chip">doc\.pdf<\/span>/)
})

test("imageFilesHtml renders only image files", () => {
  const app = harness()
  const html = app.context.imageFilesHtml([
    { type: "text", text: "done" },
    { type: "file", uri: "file:///tmp/a.png", mime: "image/png", name: "a.png" },
    { type: "file", uri: "file:///tmp/b.png" },
    { type: "file", uri: "file:///doc.pdf", mime: "application/pdf", name: "doc.pdf" },
  ])
  assert.equal((html.match(/<img/g) || []).length, 1)
  assert.match(html, /<img src="\/file\?uri=file%3A%2F%2F%2Ftmp%2Fa\.png"/)
  assert.doesNotMatch(html, /doc\.pdf/)
})

/* --------------------------------- toolSummary ------------------------------- */

test("toolSummary picks command, filePath, path, pattern, query, url, description and name", () => {
  const app = harness()
  const cases = [
    ["command", "npm test"],
    ["filePath", "/tmp/a.js"],
    ["path", "/tmp/b.js"],
    ["pattern", "TODO"],
    ["query", "search text"],
    ["url", "https://example.com"],
    ["description", "a description"],
    ["name", "tool name"],
  ]
  for (const [key, value] of cases) {
    assert.equal(app.context.toolSummary({ state: { input: { [key]: value } } }), value)
  }
  assert.equal(app.context.toolSummary({ state: { input: { name: "last", command: "first" } } }), "first")
})

test("toolSummary collapses whitespace and truncates to 160 characters", () => {
  const app = harness()
  assert.equal(app.context.toolSummary({ state: { input: { command: "a\n\tb   c" } } }), "a b c")
  assert.equal(app.context.toolSummary({ state: { input: { command: "x".repeat(200) } } }), "x".repeat(160))
  assert.equal(app.context.toolSummary({ state: { input: {} } }), "")
  assert.equal(app.context.toolSummary({ state: { input: null } }), "")
  assert.equal(app.context.toolSummary({ state: { input: "command" } }), "")
})

/* ---------------------------------- renderTool -------------------------------- */

test("renderTool renders an open running tool with escaped name, summary and content", () => {
  const app = harness()
  const message = { id: 'm"1' }
  const part = {
    id: "p<1>",
    name: "read <file>",
    state: { status: "running", input: { path: "a<b" }, content: [{ type: "text", text: "<out>" }] },
  }
  const html = app.context.renderTool(message, part)
  assert.match(html, /class="tool " data-status="running"/)
  assert.match(html, /<span class="tool-arrow">▾<\/span>/)
  assert.match(html, /data-tool="m&quot;1:p&lt;1&gt;"/)
  assert.match(html, /data-msg="m&quot;1"/)
  assert.match(html, /<span class="tool-name">read &lt;file&gt;<\/span>/)
  assert.match(html, /<span class="tool-summary">a&lt;b<\/span>/)
  assert.match(html, /<span class="tool-status">running<\/span>/)
  assert.match(html, /<pre>&lt;out&gt;<\/pre>/)
  assert.doesNotMatch(html, /tool-input/)
})

test("renderTool renders a closed completed tool with status and duration", () => {
  const app = harness()
  const part = {
    id: "p2",
    name: "bash",
    state: { status: "completed", input: { command: "ls" }, content: [] },
    time: { ran: 1000, completed: 2500 },
  }
  const html = app.context.renderTool({ id: "m2" }, part)
  assert.match(html, /class="tool collapsed" data-status="completed"/)
  assert.match(html, /<span class="tool-arrow">▸<\/span>/)
  assert.match(html, /<span class="tool-status">ok 1\.5s<\/span>/)
  assert.doesNotMatch(html, /tool-body/)
})

test("renderTool uses the created time when the start time is missing", () => {
  const app = harness()
  const part = {
    id: "p3",
    name: "bash",
    state: { status: "completed", input: { command: "ls" }, content: [] },
    time: { created: 1000, completed: 4000 },
  }
  const html = app.context.renderTool({ id: "m3" }, part)
  assert.match(html, /<span class="tool-status">ok 3\.0s<\/span>/)
})

test("renderTool renders escaped input JSON for an expanded tool", () => {
  const app = harness({ expanded: ["m4:p4"] })
  const part = {
    id: "p4",
    name: "custom",
    state: { status: "completed", input: { foo: "<bar>" } },
    time: { created: 1000, completed: 2000 },
  }
  const html = app.context.renderTool({ id: "m4" }, part)
  assert.match(html, /class="tool " data-status="completed"/)
  assert.match(html, /<span class="tool-arrow">▾<\/span>/)
  assert.ok(html.includes(`<div class="tool-input">${esc(JSON.stringify({ foo: "<bar>" }, null, 2))}</div>`))
})

test("renderTool renders error content and closes an error when the user closed it", () => {
  const app = harness()
  const part = {
    id: "p5",
    name: "bash",
    state: {
      status: "error",
      input: { command: "false" },
      error: { message: "<denied>" },
      content: [{ type: "text", text: "stderr <x>" }],
    },
  }
  const html = app.context.renderTool({ id: "m5" }, part)
  assert.match(html, /class="tool " data-status="error"/)
  assert.match(html, /<span class="tool-status">failed<\/span>/)
  assert.match(html, /<pre class="err">&lt;denied&gt;<\/pre><pre>stderr &lt;x&gt;<\/pre>/)

  app.state.closed.add("m5:p5")
  const closed = app.context.renderTool({ id: "m5" }, part)
  assert.match(closed, /class="tool collapsed" data-status="error"/)
  assert.doesNotMatch(closed, /tool-body/)
})

test("renderTool shows an image while the completed body stays collapsed", () => {
  const app = harness()
  const part = {
    id: "p6",
    name: "screenshot",
    state: {
      status: "completed",
      input: { path: "/tmp" },
      content: [
        { type: "file", uri: "file:///tmp/shot.png", mime: "image/png", name: "shot" },
        { type: "text", text: "saved" },
      ],
    },
    time: { created: 1000, completed: 2000 },
  }
  const closed = app.context.renderTool({ id: "m6" }, part)
  assert.match(closed, /class="tool collapsed"/)
  assert.match(closed, /<div class="tool-images">/)
  assert.match(closed, /<img src="\/file\?uri=file%3A%2F%2F%2Ftmp%2Fshot\.png"/)
  assert.doesNotMatch(closed, /tool-body/)
  assert.doesNotMatch(closed, /<pre>saved<\/pre>/)

  app.state.expanded.add("m6:p6")
  const open = app.context.renderTool({ id: "m6" }, part)
  assert.match(open, /class="tool " data-status="completed"/)
  assert.match(open, /<div class="tool-body">/)
  assert.match(open, /<pre>saved<\/pre>/)
  assert.equal((open.match(/<img/g) || []).length, 1)
})

/* ---------------------------------- renderPart -------------------------------- */

test("renderPart renders markdown text", () => {
  const app = harness()
  const html = app.context.renderPart({ id: "m1" }, { type: "text", text: "# Title\n\n**bold** <x>" }, 0)
  assert.equal(html, `<div class="md">${markdown("# Title\n\n**bold** <x>")}</div>`)
  assert.match(html, /<h1>Title<\/h1>/)
  assert.match(html, /<strong>bold<\/strong> &lt;x&gt;/)
})

test("renderPart renders closed and open reasoning with escaped text", () => {
  const app = harness()
  const message = { id: "m1" }
  const part = { type: "reasoning", text: "<thought>", time: { completed: 5 } }

  const closed = app.context.renderPart(message, part, 0)
  assert.match(closed, /class="reasoning  "/)
  assert.match(closed, /<button class="reason-toggle " data-reason="m1:r:0">▸ thinking<\/button>/)
  assert.doesNotMatch(closed, /reason-body/)
  assert.doesNotMatch(closed, /&lt;thought&gt;/)

  app.state.expanded.add("m1:r:0")
  const open = app.context.renderPart(message, part, 0)
  assert.match(open, /class="reasoning open "/)
  assert.match(open, /<button class="reason-toggle " data-reason="m1:r:0">▾ thinking<\/button>/)
  assert.match(open, /<div class="reason-body">&lt;thought&gt;<\/div>/)
})

test("renderPart marks live reasoning and ignores unknown parts", () => {
  const app = harness()
  const live = app.context.renderPart({ id: "m1" }, { type: "reasoning", text: "thinking" }, 1)
  assert.match(live, /class="reasoning  live"/)
  assert.match(live, /▸ thinking …/)
  assert.equal(app.context.renderPart({ id: "m1" }, { type: "widget" }, 0), "")
  assert.equal(app.context.renderPart({ id: "m1" }, null, 0), "")
  assert.equal(app.context.renderPart({ id: "m1" }, {}, 0), "")
})

test("renderPart renders a tool part", () => {
  const app = harness()
  const part = { type: "tool", id: "t1", name: "bash", state: { status: "completed", input: { command: "ls" } } }
  const html = app.context.renderPart({ id: "m1" }, part, 1)
  assert.match(html, /class="tool collapsed" data-status="completed"/)
  assert.match(html, /data-tool="m1:t1"/)
})

/* -------------------------------- isLastOfTurn ------------------------------- */

test("isLastOfTurn skips idle rows and returns true at the end of a turn", () => {
  const app = harness()
  const first = { id: "a1", type: "assistant" }
  const second = { id: "a2", type: "assistant" }
  app.state.messages = [first, { id: "i1", type: "idle" }]
  assert.equal(app.context.isLastOfTurn(first), true)

  app.state.messages = [first, { id: "i1", type: "idle" }, { id: "u1", type: "user" }]
  assert.equal(app.context.isLastOfTurn(first), true)

  app.state.messages = [first, { id: "i1", type: "idle" }, second]
  assert.equal(app.context.isLastOfTurn(first), false)
  assert.equal(app.context.isLastOfTurn(second), true)
})

/* ---------------------------------- turnStats -------------------------------- */

test("turnStats sums output and reasoning tokens and computes tokens per second", () => {
  const app = harness()
  const start = { id: "u1", type: "user", time: { created: 1000 } }
  const first = {
    id: "a1",
    type: "assistant",
    time: { created: 1000, firstToken: 1100, streamed: 1600 },
    tokens: { output: 100, reasoning: 50 },
  }
  const last = {
    id: "a2",
    type: "assistant",
    time: { created: 1600, firstToken: 1700, streamed: 2700, completed: 3500 },
    tokens: { output: 200, reasoning: 25 },
  }
  app.state.messages = [start, first, last]
  assert.deepEqual(plain(app.context.turnStats(last)), {
    duration: 2500,
    tps: 250,
    usage: { input: 0, output: 300, reasoning: 75, cacheRead: 0, cacheWrite: 0 },
  })
})

test("turnStats returns no tokens per second for incomplete streamed data", () => {
  const app = harness()
  const start = { id: "u1", type: "user", time: { created: 1000 } }
  const reply = {
    id: "a1",
    type: "assistant",
    time: { created: 1100, firstToken: 1200, completed: 2200 },
    tokens: { output: 50 },
  }
  app.state.messages = [start, reply]
  assert.deepEqual(plain(app.context.turnStats(reply)), {
    duration: 1200,
    tps: null,
    usage: { input: 0, output: 50, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
  })
})

test("turnStats starts at the nearest user or synthetic row after an idle row", () => {
  const app = harness()
  const user = { id: "u1", type: "user", time: { created: 100 } }
  const idle = { id: "i1", type: "idle" }
  const synthetic = { id: "s1", type: "synthetic", time: { created: 500 } }
  const reply = {
    id: "a1",
    type: "assistant",
    time: { created: 600, firstToken: 700, streamed: 1200, completed: 2200 },
    tokens: { output: 300, reasoning: 0 },
  }
  app.state.messages = [user, idle, synthetic, reply]
  assert.deepEqual(plain(app.context.turnStats(reply)), {
    duration: 1700,
    tps: 600,
    usage: { input: 0, output: 300, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
  })
})

test("turnStats returns null for a message that is not in the timeline", () => {
  const app = harness()
  assert.equal(app.context.turnStats({ id: "missing" }), null)
})

/* --------------------------------- replyFooter ------------------------------- */

test("replyFooter shows the agent, model, duration, rate and full timestamp for a complete reply", () => {
  const app = harness()
  const start = { id: "u1", type: "user", time: { created: 0 } }
  const reply = {
    id: "a1",
    type: "assistant",
    agent: "plan",
    model: { providerID: "openai", id: "gpt-5" },
    time: { created: 1000, firstToken: 1000, streamed: 2000, completed: 2000 },
    tokens: { output: 500, reasoning: 0 },
  }
  app.state.messages = [start, reply]
  const expected = [
    '<div class="reply-meta">',
    '<span class="reply-agent">Plan</span>',
    '<span class="sep">·</span><span>GPT-5</span>',
    '<span class="sep">·</span><span>2.0s</span>',
    '<span class="sep">·</span><span>500.0 tok/s</span>',
    '<span class="sep">·</span><span title="input 0 · output 500 · reasoning 0 · cache read 0 · cache write 0 · total 500">0 in · 500 out</span>',
    `<span class="sep">·</span><span>${fullStamp(2000)}</span>`,
    "</div>",
  ].join("")
  assert.equal(app.context.replyFooter(reply), expected)
})

test("replyFooter shows input, output and cache hits for the whole turn", () => {
  const app = harness()
  const start = { id: "u1", type: "user", time: { created: 0 } }
  const first = {
    id: "a1",
    type: "assistant",
    time: { created: 1000, firstToken: 1000, streamed: 2000 },
    tokens: { input: 600, output: 100, reasoning: 10, cache: { read: 40_000, write: 0 } },
  }
  const reply = {
    id: "a2",
    type: "assistant",
    agent: "build",
    model: { providerID: "openai", id: "gpt-5" },
    time: { created: 2000, firstToken: 2000, streamed: 3000, completed: 3000 },
    tokens: { input: 12, output: 16, reasoning: 4, cache: { read: 1600, write: 0 } },
  }
  app.state.messages = [start, first, reply]
  const html = app.context.replyFooter(reply)
  assert.match(html, /<span title="input 612 · output 116 · reasoning 14 · cache read 41600 · cache write 0 · total 42342">612 in · 130 out · 41\.6k cache hit<\/span>/)
})

test("tokenUsageHtml hides zero usage and puts cache writes in the title", () => {
  const app = harness()
  assert.equal(
    app.context.tokenUsageHtml({ input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }),
    "",
  )
  assert.equal(
    app.context.tokenUsageHtml({ input: 900, output: 50, reasoning: 10, cacheRead: 0, cacheWrite: 300 }),
    '<span title="input 900 · output 50 · reasoning 10 · cache read 0 · cache write 300 · total 1260">900 in · 60 out</span>',
  )
})

test("replyFooter omits token usage when the turn has no token counts", () => {
  const app = harness()
  const start = { id: "u1", type: "user", time: { created: 0 } }
  const reply = {
    id: "a1",
    type: "assistant",
    time: { created: 1000, firstToken: 1000, streamed: 2000, completed: 2000 },
  }
  app.state.messages = [start, reply]
  const html = app.context.replyFooter(reply)
  assert.doesNotMatch(html, / in · /)
  assert.match(html, /<span class="sep">·<\/span><span>2\.0s<\/span>/)
  assert.ok(html.includes(`<span>${fullStamp(2000)}</span>`))
})

test("replyFooter is empty until the reply is complete", () => {
  const app = harness()
  const reply = { id: "a1", type: "assistant", time: { created: 1000 } }
  app.state.messages = [reply]
  assert.equal(app.context.replyFooter(reply), "")
})

/* ------------------------------- renderAssistant ----------------------------- */

test("renderAssistant merges the head for the same agent and model", () => {
  const app = harness()
  const previous = { type: "assistant", agent: "plan", model: { providerID: "openai", id: "gpt-5" } }
  const reply = {
    id: "a2",
    type: "assistant",
    agent: "plan",
    model: { providerID: "openai", id: "gpt-5" },
    content: [{ type: "text", text: "next" }],
    time: { created: 2000 },
  }
  app.state.messages = [previous, reply]
  const html = app.context.renderAssistant(reply, previous)
  assert.match(html, /<article class="msg assistant cont" data-id="a2">/)
  assert.doesNotMatch(html, /msg-head/)
  assert.doesNotMatch(html, /role assistant/)
  assert.match(html, /<div class="msg-body"><div class="md"><p>next<\/p><\/div><\/div>/)

  const otherModel = { ...reply, model: { providerID: "openai", id: "gpt-4" } }
  assert.match(app.context.renderAssistant(otherModel, previous), /<div class="msg-head">/)
  const otherAgent = { ...reply, agent: "build" }
  assert.match(app.context.renderAssistant(otherAgent, previous), /<div class="msg-head">/)
  const otherProvider = { ...reply, model: { providerID: "other", id: "gpt-5" } }
  assert.match(app.context.renderAssistant(otherProvider, previous), /<div class="msg-head">/)
})

test("renderAssistant shows the head for a different agent or model with escaped text", () => {
  const app = harness()
  const previous = { type: "assistant", agent: "plan", model: { providerID: "openai", id: "gpt-5" } }
  const reply = {
    id: 'a"3',
    type: "assistant",
    agent: "build <x>",
    model: { providerID: "p<&", id: 'm">' },
    content: [],
    time: {},
  }
  app.state.messages = [reply]
  const html = app.context.renderAssistant(reply, previous)
  assert.match(html, /<article class="msg assistant " data-id="a&quot;3">/)
  assert.match(html, /<span class="role assistant">build &lt;x&gt;<\/span>/)
  assert.match(html, /<span class="muted small">p&lt;&amp;\/m&quot;&gt;<\/span>/)
  assert.match(html, /<div class="msg-body"><span class="muted">…<\/span><\/div>/)
})

test("renderAssistant shows only a non-standard finish reason", () => {
  const app = harness()
  const base = { id: "a1", type: "assistant", agent: "assistant", content: [] }
  for (const finish of ["stop", "tool-calls"]) {
    const html = app.context.renderAssistant({ ...base, finish }, null)
    assert.doesNotMatch(html, new RegExp(`muted small">${finish}`))
  }
  const html = app.context.renderAssistant({ ...base, finish: 'length <max>' }, null)
  assert.match(html, /<span class="muted small">length &lt;max&gt;<\/span>/)
})

/* --------------------------------- renderShell ------------------------------- */

test("renderShell escapes the command and output", () => {
  const app = harness()
  const message = {
    id: 's"1',
    type: "shell",
    command: 'echo "<hi>" & bye',
    output: { output: "<out> & done" },
    time: {},
  }
  const html = app.context.renderShell(message)
  assert.match(html, /data-id="s&quot;1"/)
  assert.match(html, /\$ echo &quot;&lt;hi&gt;&quot; &amp; bye/)
  assert.match(html, /<pre>&lt;out&gt; &amp; done<\/pre>/)
})

test("renderShell omits the output block when there is no output", () => {
  const app = harness()
  const html = app.context.renderShell({ id: "s1", type: "shell", command: "pwd", output: {} })
  assert.match(html, /\$ pwd/)
  assert.doesNotMatch(html, /<pre>/)
})

/* -------------------------------- renderNotice ------------------------------- */

test("renderNotice renders nothing for an idle row", () => {
  const app = harness()
  assert.equal(app.context.renderNotice({ type: "idle", text: "ignored" }), "")
})

test("renderNotice renders an escaped skill notice", () => {
  const app = harness()
  const html = app.context.renderNotice({ id: 's"1', type: "skill", name: "<review>" })
  assert.equal(
    html,
    '<article class="msg" data-id="s&quot;1"><div class="notice"><span class="notice-type">skill</span> &lt;review&gt;</div></article>',
  )
})

test("renderNotice renders and escapes a compaction notice", () => {
  const app = harness()
  const html = app.context.renderNotice({ id: "c1", type: "compaction", status: "done" })
  assert.match(html, /<span class="notice-type">compaction<\/span> done/)
  const escaped = app.context.renderNotice({ id: "c2", type: "compaction", status: "<done>" })
  assert.match(escaped, /<span class="notice-type">compaction<\/span> &lt;done&gt;/)
})

test("renderNotice renders a short notice with escaped type and text", () => {
  const app = harness()
  const html = app.context.renderNotice({ id: 'n"1', type: "notice<&>", text: "short <text> & more" })
  assert.equal(
    html,
    '<article class="msg" data-id="n&quot;1"><div class="notice"><span class="notice-type">notice&lt;&amp;&gt;</span> short &lt;text&gt; &amp; more</div></article>',
  )
})

test("renderNotice folds long text into a details block with escaped content", () => {
  const app = harness()
  const text = `<start> ${"x".repeat(300)} <end>`
  const label = text.replace(/\s+/g, " ").slice(0, 90)
  const html = app.context.renderNotice({ id: "n2", type: "notice", text })
  assert.match(html, /<details class="notice-fold">/)
  assert.ok(html.includes(`<span class="muted">${esc(label.slice(0, 120))}…</span>`))
  assert.ok(html.includes(`<pre>${esc(text)}</pre>`))
  assert.match(html, /<\/details><\/article>$/)
})

/* -------------------------------- timelineRows ------------------------------- */

test("timelineRows skips idle rows, inserts the older row and appends an absent draft", () => {
  const app = harness()
  app.state.messages = [
    { id: "u1", type: "user" },
    { id: "i1", type: "idle" },
    { id: "a1", type: "assistant" },
  ]
  app.state.loadingOlder = true
  app.state.edit = { messageID: "draft-1", text: "draft" }
  const rows = app.context.timelineRows()
  assert.deepEqual(plain(rows.map((row) => row.id)), ["@older", "u1", "a1", "draft-1"])
  assert.equal(rows[0].older, true)
  assert.equal(rows[1].previous, null)
  assert.equal(rows[2].previous.id, "u1")
  assert.equal(rows[3].draft, true)
  assert.equal(rows[3].message, undefined)
})

test("timelineRows does not insert an older row or a draft for an existing message", () => {
  const app = harness()
  app.state.messages = [{ id: "u1", type: "user" }]
  app.state.edit = { messageID: "u1", text: "draft" }
  assert.deepEqual(plain(app.context.timelineRows().map((row) => row.id)), ["u1"])
})

/* ---------------------------------- rowHeight -------------------------------- */

test("rowHeight uses the measured height and falls back to the estimates", () => {
  const app = harness({ heights: { u1: 240 } })
  assert.equal(app.context.rowHeight({ id: "u1", message: {} }), 240)
  assert.equal(app.context.rowHeight({ id: "unknown", message: {} }), 96)
  assert.equal(app.context.rowHeight({ id: "@older", older: true }), 32)
})

test("timelineRowId reads the message id and the older row id", () => {
  const app = harness()
  const node = (attributes) => ({ getAttribute: (name) => attributes[name] ?? null })
  assert.equal(app.context.timelineRowId(node({ "data-id": "m1" })), "m1")
  assert.equal(app.context.timelineRowId(node({ "data-row-id": "@older" })), "@older")
  assert.equal(app.context.timelineRowId(node({})), "")
})

test("canReuseTimelineRow keeps an unchanged message and a draft row", () => {
  const app = harness()
  const message = { id: "m1" }
  assert.equal(app.context.canReuseTimelineRow(null, { id: "m1", message }), false)
  assert.equal(app.context.canReuseTimelineRow({ id: "m1", message }, { id: "m1", message }), true)
  assert.equal(
    app.context.canReuseTimelineRow({ id: "m1", message }, { id: "m1", message: { ...message } }),
    false,
  )
  assert.equal(app.context.canReuseTimelineRow({ id: "d1", draft: true }, { id: "d1", draft: true }), true)
  assert.equal(
    app.context.canReuseTimelineRow({ id: "@older", older: true }, { id: "@older", older: true }),
    true,
  )
})
