import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import { escapeHtml as esc } from "../public/lib.js"

const source = fs.readFileSync(new URL("../public/js/parts/06-events.js", import.meta.url), "utf8")

function harness(api = async () => ({})) {
  const nodes = new Map()
  const $ = (selector) => {
    if (!nodes.has(selector)) {
      nodes.set(selector, {
        hidden: true,
        value: "",
        innerHTML: "",
        textContent: "",
        className: "",
        classList: { add() {}, remove() {}, contains: () => false },
        querySelector: () => null,
        querySelectorAll: () => [],
        focus() {},
        scrollIntoView(options) {
          calls.scrolls.push({ selector, options })
        },
      })
    }
    return nodes.get(selector)
  }
  const state = {
    currentId: "session-a",
    questions: new Set(),
    permissions: [],
    forms: [],
    formAnswers: {},
    formCustom: {},
    formKey: null,
  }
  const calls = {
    renderSessions: 0,
    updateStatus: 0,
    renderQuestions: 0,
    loadQuestions: 0,
    loadPermissions: [],
    loadForms: [],
    reloads: [],
    toasts: [],
    notifications: [],
    scrolls: [],
    timelines: [],
    selections: [],
  }
  const context = vm.createContext({
    state,
    $,
    api,
    esc,
    renderTimeline: (bottom) => calls.timelines.push(bottom),
    isStuck: () => false,
    selectSession: async (id) => {
      calls.selections.push(id)
      state.currentId = id
      state.forms = [{ id: "pending", sessionID: id }]
    },
    renderSessions: () => {
      calls.renderSessions += 1
    },
    updateStatus: () => {
      calls.updateStatus += 1
    },
    loadPermissions: (sessionID) => {
      calls.loadPermissions.push(sessionID)
    },
    loadForms: (sessionID) => {
      calls.loadForms.push(sessionID)
    },
    loadQuestions: () => {
      calls.loadQuestions += 1
    },
    toast: (message, kind) => {
      calls.toasts.push({ message, kind })
    },
    scheduleReload: (delay) => {
      calls.reloads.push(delay)
    },
    document: { hidden: false },
    config: { desktopNotifications: false },
  })
  vm.runInContext(source, context)
  const renderQuestions = context.renderQuestions
  context.renderQuestions = (...args) => {
    calls.renderQuestions += 1
    return renderQuestions(...args)
  }
  context.notifyBackground = (sessionID, body) => {
    calls.notifications.push([sessionID, body])
  }
  return { context, state, $, calls }
}

const plain = (value) => JSON.parse(JSON.stringify(value))

/* ------------------------------ question queue ------------------------------- */

test("questionQueueText counts the remaining questions", () => {
  const app = harness()
  assert.equal(app.context.questionQueueText(3), "2 more waiting")
  assert.equal(app.context.questionQueueText(2), "1 more waiting")
  assert.equal(app.context.questionQueueText(1), "")
  assert.equal(app.context.questionQueueText(0), "")
})

/* ------------------------------- permissionCard ------------------------------ */

test("permissionCard escapes its fields and shows the queue line", () => {
  const app = harness()
  app.state.permissions = [{ id: "p1" }, { id: "p2" }, { id: "p3" }]
  const html = app.context.permissionCard({
    action: 'run "cmd" <now>',
    resources: ["src/<file>", "a&b"],
    message: 'Allow "this"?',
  })
  assert.match(html, /<div class="perm-action">run &quot;cmd&quot; &lt;now&gt;<\/div>/)
  assert.ok(html.includes('<div class="perm-resources">src/&lt;file&gt;\na&amp;b</div>'))
  assert.match(html, /<div class="perm-message">Allow &quot;this&quot;\?<\/div>/)
  assert.match(html, /<div class="perm-queue muted">2 more waiting<\/div>/)
})

test("permissionCard uses a fallback action and hides the queue for one permission", () => {
  const app = harness()
  app.state.permissions = [{ id: "p1" }]
  const html = app.context.permissionCard({})
  assert.match(html, /<div class="perm-action">unknown action<\/div>/)
  assert.doesNotMatch(html, /perm-queue/)
})

/* ------------------------------- replyPermission ----------------------------- */

test("replyPermission posts the exact decision", async () => {
  for (const decision of ["once", "always", "reject"]) {
    const calls = []
    const app = harness(async (url, options) => {
      calls.push({ url, options })
      return {}
    })
    app.state.permissions = [{ id: "perm-1", sessionID: "session-a" }]
    await app.context.replyPermission(decision)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, "/api/session/session-a/permission/perm-1/reply")
    assert.equal(calls[0].options.method, "POST")
    assert.equal(calls[0].options.body, JSON.stringify({ decision }))
  }
})

test("replyPermission removes only the answered permission", async () => {
  const app = harness(async () => ({}))
  app.state.permissions = [
    { id: "perm-1", sessionID: "session-a" },
    { id: "perm-2", sessionID: "session-b" },
  ]
  await app.context.replyPermission("once")
  assert.deepEqual(plain(app.state.permissions.map((item) => item.id)), ["perm-2"])
  assert.equal(app.calls.renderQuestions, 1)
})

test("replyPermission shows an API error and keeps the permission", async () => {
  const app = harness(async () => {
    throw new Error("denied")
  })
  app.state.permissions = [{ id: "perm-1", sessionID: "session-a" }]
  await app.context.replyPermission("once")
  assert.equal(app.state.permissions.length, 1)
  assert.deepEqual(plain(app.calls.toasts), [{ message: "denied", kind: "error" }])
  assert.equal(app.calls.renderQuestions, 0)
})

/* ------------------------------- renderFormField ----------------------------- */

test("renderFormField renders string options with escaped text and a selected value", () => {
  const app = harness()
  const key = 'mode"<'
  app.state.formAnswers[key] = 'a"<'
  const html = app.context.renderFormField({
    key,
    title: "Pick <one>",
    description: "Desc & more",
    required: true,
    type: "string",
    options: [
      { value: 'a"<', label: "A <label>", description: "A & desc" },
      { value: "b", label: "B" },
    ],
  })
  assert.match(html, /<div class="form-label">Pick &lt;one&gt; <span class="req">\*<\/span><\/div>/)
  assert.match(html, /<div class="form-desc">Desc &amp; more<\/div>/)
  assert.match(html, /name="f-mode&quot;&lt;" value="a&quot;&lt;" data-key="mode&quot;&lt;" checked/)
  assert.match(html, /<span class="opt-label">A &lt;label&gt;<\/span><span class="opt-desc">A &amp; desc<\/span>/)
  assert.match(html, /value="b"[^>]*data-key="mode&quot;&lt;"/)
  assert.doesNotMatch(html, /value="b"[^>]*checked/)
  assert.doesNotMatch(html, /data-custom/)
})

test("renderFormField selects the custom option and shows the custom text", () => {
  const app = harness()
  const field = {
    key: "choice",
    title: "Choice",
    type: "string",
    custom: true,
    options: [{ value: "a", label: "A" }],
  }
  app.state.formAnswers.choice = "__custom__"
  app.state.formCustom.choice = 'typed "x"'
  let html = app.context.renderFormField(field)
  assert.match(html, /value="__custom__"[^>]*checked/)
  assert.ok(html.includes('data-custom="choice" placeholder="Type a value" value="typed &quot;x&quot;"'))

  app.state.formAnswers.choice = "other <value>"
  app.state.formCustom.choice = ""
  html = app.context.renderFormField(field)
  assert.match(html, /value="__custom__"[^>]*checked/)
  assert.ok(html.includes('data-custom="choice" placeholder="Type a value" value="other &lt;value&gt;"'))
})

test("renderFormField renders a plain string with an escaped value and placeholder", () => {
  const app = harness()
  app.state.formAnswers.name = 'Ada "Lovelace" & <x>'
  const html = app.context.renderFormField({
    key: "name",
    title: "Name",
    type: "string",
    placeholder: "Type <name>",
  })
  assert.match(
    html,
    /data-key="name" value="Ada &quot;Lovelace&quot; &amp; &lt;x&gt;" placeholder="Type &lt;name&gt;"/,
  )
})

test("renderFormField renders a boolean checkbox", () => {
  const app = harness()
  app.state.formAnswers.flag = true
  let html = app.context.renderFormField({ key: "flag", title: "Flag", type: "boolean" })
  assert.match(html, /<input type="checkbox" data-key="flag" checked \/>/)
  app.state.formAnswers.flag = false
  html = app.context.renderFormField({ key: "flag", title: "Flag", type: "boolean" })
  assert.doesNotMatch(html, /data-key="flag"[^>]*checked/)
})

test("renderFormField renders number and integer inputs", () => {
  const app = harness()
  app.state.formAnswers.amount = 4.5
  let html = app.context.renderFormField({ key: "amount", title: "Amount", type: "number" })
  assert.match(html, /type="number" step="any" data-key="amount" value="4\.5"/)

  app.state.formAnswers.count = 3
  html = app.context.renderFormField({ key: "count", title: "Count", type: "integer" })
  assert.match(html, /type="number" step="1" data-key="count" value="3"/)

  app.state.formAnswers.amount = '"><img src=x>'
  for (const type of ["number", "integer"]) {
    html = app.context.renderFormField({ key: "amount", title: "Amount", type })
    assert.match(html, /value="&quot;&gt;&lt;img src=x&gt;"/)
    assert.doesNotMatch(html, /<img/)
  }
})

test("renderFormField renders a multiselect with escaped options", () => {
  const app = harness()
  app.state.formAnswers.tags = ["b"]
  const html = app.context.renderFormField({
    key: "tags",
    title: "Tags",
    type: "multiselect",
    options: [
      { value: "a", label: "A <x>", description: "first & one" },
      { value: "b", label: "B" },
    ],
  })
  assert.match(html, /data-multi="tags" value="a"/)
  assert.match(html, /<span class="opt-label">A &lt;x&gt;<\/span><span class="opt-desc">first &amp; one<\/span>/)
  assert.match(html, /data-multi="tags" value="b" checked/)
  assert.doesNotMatch(html, /data-multi="tags" value="a"[^>]*checked/)
})

test("renderFormField renders an external link with an escaped URL", () => {
  const app = harness()
  const html = app.context.renderFormField({
    key: "link",
    title: "Link <x>",
    type: "external",
    url: 'https://example.com/?a=1&b="x"',
  })
  assert.match(html, /<div class="form-label">Link &lt;x&gt;<\/div>/)
  assert.match(
    html,
    /<a class="form-link" href="https:\/\/example\.com\/\?a=1&amp;b=&quot;x&quot;" target="_blank" rel="noreferrer">open<\/a>/,
  )
})

test("renderFormField hides a hidden field", () => {
  const app = harness()
  assert.equal(app.context.renderFormField({ key: "secret", hidden: true, type: "string", title: "Secret" }), "")
})

/* ------------------------------ resetFormAnswers ----------------------------- */

test("resetFormAnswers applies field defaults and type-specific defaults", () => {
  const app = harness()
  app.state.formAnswers = { old: "value" }
  app.state.formCustom = { old: "custom" }
  app.state.formKey = "old"
  app.context.resetFormAnswers({
    id: "form-1",
    fields: [
      { key: "name", type: "string", default: "Ada" },
      { key: "flag", type: "boolean" },
      { key: "tags", type: "multiselect" },
      { key: "count", type: "number" },
      { key: "integer", type: "integer" },
      { key: "link", type: "external" },
      { key: "on", type: "boolean", default: true },
      { key: "zero", type: "number", default: 0 },
    ],
  })
  assert.equal(app.state.formKey, "form-1")
  assert.deepEqual(plain(app.state.formAnswers), {
    name: "Ada",
    flag: false,
    tags: [],
    count: "",
    integer: "",
    link: "",
    on: true,
    zero: 0,
  })
  assert.deepEqual(plain(app.state.formCustom), {})
})

/* ---------------------------------- formCard --------------------------------- */

test("formCard keeps answers when the form ID does not change", () => {
  const app = harness()
  app.state.formKey = "form-1"
  app.state.formAnswers = { answer: "kept" }
  app.state.forms = [{ id: "form-1" }, { id: "form-2" }]
  const html = app.context.formCard({
    id: "form-1",
    title: "Title <&>",
    fields: [{ key: "answer", title: "Answer", type: "string" }],
  })
  assert.deepEqual(plain(app.state.formAnswers), { answer: "kept" })
  assert.equal(app.state.formKey, "form-1")
  assert.match(html, /<span id="form-title">Title &lt;&amp;&gt;<\/span>/)
  assert.match(html, /<div class="form-label">Answer<\/div>/)
  assert.match(html, /<div class="form-queue muted">1 more waiting<\/div>/)
})

test("formCard resets answers when the form ID changes", () => {
  const app = harness()
  app.state.formKey = "form-1"
  app.state.formAnswers = { answer: "stale" }
  app.state.forms = [{ id: "form-2" }]
  const html = app.context.formCard({ id: "form-2", fields: [{ key: "count", type: "number" }] })
  assert.equal(app.state.formKey, "form-2")
  assert.deepEqual(plain(app.state.formAnswers), { count: "" })
  assert.match(html, /<span id="form-title">question<\/span>/)
  assert.doesNotMatch(html, /form-queue/)
})

/* --------------------------------- submitForm -------------------------------- */

test("submitForm posts converted answers and removes the form", async () => {
  const calls = []
  const app = harness(async (url, options) => {
    calls.push({ url, options })
    return {}
  })
  const form = {
    id: "form-1",
    sessionID: "session-a",
    fields: [
      { key: "hidden", type: "string", hidden: true },
      { key: "link", type: "external", url: "https://example.com" },
      { key: "count", type: "integer" },
      { key: "ratio", type: "number" },
      { key: "choice", type: "string", custom: true, options: [{ value: "a", label: "A" }] },
      { key: "empty", type: "string" },
      { key: "tags", type: "multiselect" },
      { key: "flag", type: "boolean" },
      { key: "name", type: "string" },
    ],
  }
  app.state.forms = [form]
  app.state.formKey = "form-1"
  app.state.formAnswers = {
    hidden: "secret",
    link: "ignored",
    count: "7",
    ratio: "2.5",
    choice: "__custom__",
    empty: "",
    tags: [],
    flag: false,
    name: "Ada",
  }
  app.state.formCustom = { choice: "  custom text  " }
  await app.context.submitForm()

  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, "/api/session/session-a/form/form-1/reply")
  assert.equal(calls[0].options.method, "POST")
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    answer: {
      count: 7,
      ratio: 2.5,
      choice: "  custom text  ",
      flag: false,
      name: "Ada",
    },
  })
  assert.deepEqual(plain(app.state.forms), [])
  assert.equal(app.state.formKey, null)
  assert.equal(app.calls.renderQuestions, 1)
  assert.equal(app.calls.toasts[0].message, "Answer sent")
  assert.equal(app.calls.toasts[0].kind, undefined)
  assert.deepEqual(plain(app.calls.reloads), [120])
  assert.equal(app.calls.loadQuestions, 1)
})

test("submitForm blocks a required empty answer without an API call", async () => {
  let called = false
  const app = harness(async () => {
    called = true
    return {}
  })
  app.state.forms = [
    {
      id: "form-1",
      sessionID: "session-a",
      fields: [{ key: "name", type: "string", required: true, title: "Name <x>" }],
    },
  ]
  app.state.formAnswers = { name: "" }
  await app.context.submitForm()
  assert.equal(called, false)
  assert.equal(app.calls.toasts[0].message, 'Answer "Name <x>"')
  assert.equal(app.calls.toasts[0].kind, "error")
})

test("submitForm shows an API error and keeps the form", async () => {
  const app = harness(async () => {
    throw new Error("offline")
  })
  app.state.forms = [{ id: "form-1", sessionID: "session-a", fields: [{ key: "name", type: "string" }] }]
  app.state.formKey = "form-1"
  app.state.formAnswers = { name: "Ada" }
  await app.context.submitForm()
  assert.equal(app.state.forms.length, 1)
  assert.equal(app.state.formKey, "form-1")
  assert.deepEqual(plain(app.calls.toasts), [{ message: "offline", kind: "error" }])
  assert.equal(app.calls.renderQuestions, 0)
  assert.equal(app.calls.loadQuestions, 0)
  assert.deepEqual(plain(app.calls.reloads), [])
})

/* --------------------------------- cancelForm -------------------------------- */

test("cancelForm sends DELETE with the exact form IDs and removes the form", async () => {
  const calls = []
  const app = harness(async (url, options) => {
    calls.push({ url, options })
    return {}
  })
  app.state.forms = [
    { id: "form-1", sessionID: "session-a" },
    { id: "form-2", sessionID: "session-b" },
  ]
  app.state.formKey = "form-1"
  await app.context.cancelForm()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, "/api/session/session-a/form/form-1")
  assert.equal(calls[0].options.method, "DELETE")
  assert.deepEqual(plain(app.state.forms.map((item) => item.id)), ["form-2"])
  assert.equal(app.calls.renderQuestions, 1)
  assert.equal(app.calls.loadQuestions, 1)
})

test("cancelForm shows an API error and keeps the form", async () => {
  const app = harness(async () => {
    throw new Error("cannot cancel")
  })
  app.state.forms = [{ id: "form-1", sessionID: "session-a" }]
  app.state.formKey = "form-1"
  await app.context.cancelForm()
  assert.equal(app.state.forms.length, 1)
  assert.equal(app.state.formKey, "form-1")
  assert.deepEqual(plain(app.calls.toasts), [{ message: "cannot cancel", kind: "error" }])
})

/* --------------------------------- handleEvent ------------------------------- */

test("handleEvent permission.asked marks the session and loads permissions for the current session only", () => {
  const app = harness()
  app.context.handleEvent({ type: "permission.asked", data: { sessionID: "session-a" } })
  assert.equal(app.state.questions.has("session-a"), true)
  assert.deepEqual(plain(app.calls.loadPermissions), ["session-a"])
  assert.deepEqual(plain(app.calls.notifications), [["session-a", "The session asks for permission."]])
  assert.equal(app.calls.renderSessions, 1)
  assert.equal(app.calls.updateStatus, 1)

  app.context.handleEvent({ type: "permission.asked", data: { sessionID: "session-b" } })
  assert.equal(app.state.questions.has("session-b"), true)
  assert.deepEqual(plain(app.calls.loadPermissions), ["session-a"])
  assert.equal(app.calls.renderSessions, 2)
  assert.equal(app.calls.updateStatus, 2)
  assert.deepEqual(plain(app.calls.notifications), [
    ["session-a", "The session asks for permission."],
    ["session-b", "The session asks for permission."],
  ])
})

test("handleEvent permission.replied drops the permission and clears the question", () => {
  const app = harness()
  app.state.permissions = [{ id: "perm-1", sessionID: "session-a" }]
  app.state.questions = new Set(["session-a"])
  app.context.handleEvent({ type: "permission.replied", data: { id: "perm-1" } })
  assert.deepEqual(plain(app.state.permissions), [])
  assert.equal(app.state.questions.has("session-a"), false)
  assert.equal(app.calls.renderQuestions, 1)
  assert.equal(app.calls.loadQuestions, 1)
})

test("handleEvent form.created marks the session and loads forms for the current session only", () => {
  const app = harness()
  app.context.handleEvent({ type: "form.created", data: { form: { id: "form-1", sessionID: "session-a" } } })
  assert.equal(app.state.questions.has("session-a"), true)
  assert.deepEqual(plain(app.calls.loadForms), ["session-a"])
  assert.equal(app.calls.renderSessions, 1)
  assert.equal(app.calls.updateStatus, 1)

  app.context.handleEvent({ type: "form.created", data: { form: { id: "form-2", sessionID: "session-b" } } })
  assert.equal(app.state.questions.has("session-b"), true)
  assert.deepEqual(plain(app.calls.loadForms), ["session-a"])
  assert.equal(app.calls.renderSessions, 2)
  assert.equal(app.calls.updateStatus, 2)
})

test("handleEvent form replies reload forms for the current session only", () => {
  const app = harness()
  app.context.handleEvent({ type: "form.replied", data: { sessionID: "session-a" } })
  app.context.handleEvent({ type: "form.replied", data: { sessionID: "session-b" } })
  app.context.handleEvent({ type: "form.cancelled", data: { sessionID: "session-a" } })
  app.context.handleEvent({ type: "form.cancelled", data: { sessionID: "session-b" } })
  assert.deepEqual(plain(app.calls.loadForms), ["session-a", "session-a"])
  assert.equal(app.calls.loadQuestions, 4)
})

/* ----------------------------- syncCurrentQuestion --------------------------- */

test("syncCurrentQuestion adds the current session for a permission", () => {
  const app = harness()
  app.state.permissions = [{ id: "perm-1" }]
  app.context.syncCurrentQuestion()
  assert.equal(app.state.questions.has("session-a"), true)
  assert.equal(app.calls.renderSessions, 1)
  assert.equal(app.calls.updateStatus, 1)
})

test("syncCurrentQuestion adds the current session for a form", () => {
  const app = harness()
  app.state.forms = [{ id: "form-1", fields: [] }]
  app.context.syncCurrentQuestion()
  assert.equal(app.state.questions.has("session-a"), true)
  assert.equal(app.calls.renderSessions, 1)
  assert.equal(app.calls.updateStatus, 1)
})

test("syncCurrentQuestion removes only the current session when no question exists", () => {
  const app = harness()
  app.state.questions = new Set(["session-a", "session-b"])
  app.context.syncCurrentQuestion()
  assert.equal(app.state.questions.has("session-a"), false)
  assert.equal(app.state.questions.has("session-b"), true)
})

test("syncCurrentQuestion does nothing without a current session", () => {
  const app = harness()
  app.state.currentId = null
  app.state.questions = new Set(["session-a"])
  app.context.syncCurrentQuestion()
  assert.equal(app.state.questions.has("session-a"), true)
  assert.equal(app.calls.renderSessions, 0)
  assert.equal(app.calls.updateStatus, 0)
})
