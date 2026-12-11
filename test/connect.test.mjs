import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import { escapeHtml } from "../public/lib.js"

const source = fs.readFileSync(new URL("../public/js/parts/14f-connect.js", import.meta.url), "utf8")
const plain = (value) => JSON.parse(JSON.stringify(value))

function fakeTimers() {
  let nextID = 0
  const pending = new Map()
  return {
    set(callback, delay) {
      const id = (nextID += 1)
      pending.set(id, { callback, delay })
      return id
    },
    clear(id) {
      pending.delete(id)
    },
    get size() {
      return pending.size
    },
    delays() {
      return [...pending.values()].map((entry) => entry.delay)
    },
    run() {
      const entries = [...pending.values()]
      pending.clear()
      return entries.map((entry) => entry.callback())
    },
  }
}

function harness(handler = async () => ({ data: [] })) {
  const timers = fakeTimers()
  const nodes = new Map()
  const node = (selector) => {
    if (!nodes.has(selector)) {
      nodes.set(selector, {
        hidden: true,
        value: "",
        checked: false,
        disabled: false,
        textContent: "",
        innerHTML: "",
        className: "",
        dataset: {},
        listeners: {},
        addEventListener(type, callback) {
          this.listeners[type] = callback
        },
        focus() {
          document.activeElement = this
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
        closest() {
          return null
        },
      })
    }
    return nodes.get(selector)
  }
  const document = {
    activeElement: null,
    body: {},
    hidden: false,
    querySelector() {
      return null
    },
    querySelectorAll() {
      return []
    },
    getElementById(id) {
      return node(`#${id}`)
    },
  }
  const state = {
    sessions: [{ id: "session-a", location: { directory: "/project" } }],
    currentId: "session-a",
    recentDirs: [],
  }
  const calls = { api: [], toasts: [], refresh: 0 }
  const api = async (url, options = {}) => {
    const entry = {
      url,
      method: options.method || "GET",
      body: options.body ? JSON.parse(options.body) : null,
    }
    calls.api.push(entry)
    return handler(url, options)
  }
  const context = vm.createContext({
    state,
    api,
    $: node,
    esc: escapeHtml,
    document,
    currentSession: () => state.sessions[0],
    locationQuery: (directory) => {
      const params = new URLSearchParams()
      if (directory) params.set("location[directory]", directory)
      return params.toString() ? `?${params}` : ""
    },
    closePromptMenu() {},
    toast(message, kind = "") {
      calls.toasts.push({ message, kind })
    },
    async refreshConfiguration() {
      calls.refresh += 1
    },
    navigator: { clipboard: { writeText: async () => {} } },
    window: { open() {} },
    URL,
    URLSearchParams,
    setTimeout: (callback, delay) => timers.set(callback, delay),
    clearTimeout: (id) => timers.clear(id),
  })
  vm.runInContext(source, context)
  return {
    context,
    document,
    state,
    calls,
    timers,
    node,
    run: (code) => vm.runInContext(code, context),
  }
}

const keyIntegration = {
  id: "deepseek",
  name: "DeepSeek",
  methods: [{ type: "key" }],
  connections: [],
}

const oauthIntegration = {
  id: "openai",
  name: "OpenAI",
  methods: [{ id: "chatgpt-token-sharing", type: "oauth", label: "Sign in with ChatGPT" }],
  connections: [],
}

const commandIntegration = {
  id: "claude-agent",
  name: "Claude Agent",
  methods: [{ id: "claude-login", type: "command", label: "Claude Code login" }],
  connections: [],
}

function setup(app, integration, methodID) {
  app.document.getElementById("connect-title").textContent = ""
  app.run(
    `connectState.open = true
     connectState.integrations = ${JSON.stringify([integration])}
     connectState.integrationID = ${JSON.stringify(integration.id)}
     connectState.methodID = ${JSON.stringify(methodID)}
     connectState.answers = {}
     connectState.custom = {}`,
  )
  app.node("#connect-wrap").hidden = false
}

/* ---------------------------------- forms ----------------------------------- */

test("connectCollectAnswer keeps active fields, skips inactive fields and applies hidden defaults", () => {
  const app = harness()
  const fields = [
    { key: "kind", title: "Kind", type: "string", required: true, options: [{ value: "a" }, { value: "b" }] },
    {
      key: "url",
      title: "URL",
      type: "string",
      required: true,
      pattern: "^https?://",
      when: [{ key: "kind", op: "eq", value: "b" }],
    },
    { key: "server", type: "string", hidden: true, default: "https://opencode.ai/console" },
  ]
  const answer = app.run(
    `connectCollectAnswer(${JSON.stringify(fields)}, { kind: "a", url: "" }, {})`,
  )
  assert.deepEqual(plain(answer), { kind: "a", server: "https://opencode.ai/console" })

  assert.throws(
    () => app.run(`connectCollectAnswer(${JSON.stringify(fields)}, { kind: "b", url: "" }, {})`),
    /Answer "URL"/,
  )
  assert.throws(
    () => app.run(`connectCollectAnswer(${JSON.stringify(fields)}, { kind: "b", url: "ftp://x" }, {})`),
    /URL does not match the pattern/,
  )
})

test("connectCollectAnswer requires an external acknowledgement", () => {
  const app = harness()
  const fields = [{ key: "done", title: "Finished", type: "external", required: true }]
  assert.throws(
    () => app.run(`connectCollectAnswer(${JSON.stringify(fields)}, { done: false }, {})`),
    /Confirm "Finished"/,
  )
  assert.deepEqual(
    plain(app.run(`connectCollectAnswer(${JSON.stringify(fields)}, { done: true }, {})`)),
    { done: true },
  )
})

test("connectCollectAnswer resolves a custom option and rejects an unknown option", () => {
  const app = harness()
  const fields = [
    {
      key: "region",
      title: "Region",
      type: "string",
      required: true,
      options: [{ value: "us" }],
      custom: true,
    },
  ]
  assert.deepEqual(
    plain(app.run(`connectCollectAnswer(${JSON.stringify(fields)}, { region: "__custom__" }, { region: "eu" })`)),
    { region: "eu" },
  )
  assert.throws(
    () => app.run(`connectCollectAnswer(${JSON.stringify(fields)}, { region: "" }, {})`),
    /Answer "Region"/,
  )
})

test("connectCopyText prefers a device code and falls back to the URL", () => {
  const app = harness()
  assert.equal(
    app.run('connectCopyText({ instructions: "Enter code: A913-EA0A", url: "https://example.test" })'),
    "A913-EA0A",
  )
  assert.equal(
    app.run('connectCopyText({ instructions: "Open the page", url: "https://example.test" })'),
    "https://example.test",
  )
  assert.equal(app.run("connectCopyText({})"), "")
})

/* ---------------------------------- lists ----------------------------------- */

test("connectFilteredIntegrations searches names and IDs and sorts by name", () => {
  const app = harness()
  app.run(
    `connectState.integrations = [
      { id: "zeta", name: "Zeta" },
      { id: "alpha", name: "Alpha" },
      { id: "beta", name: "Beta" }
    ]`,
  )
  assert.deepEqual(plain(app.run("connectFilteredIntegrations().map((item) => item.id)")), [
    "alpha",
    "beta",
    "zeta",
  ])
  app.run('connectState.search = "zet"')
  assert.deepEqual(plain(app.run("connectFilteredIntegrations().map((item) => item.id)")), ["zeta"])
  app.run('connectState.search = "beta"')
  assert.deepEqual(plain(app.run("connectFilteredIntegrations().map((item) => item.id)")), ["beta"])
})

test("connectRowMeta shows accounts, re-authentication and environment names", () => {
  const app = harness()
  assert.equal(
    app.run('connectRowMeta({ connections: [{ type: "credential", id: "c1" }], methods: [] })'),
    "1 account",
  )
  assert.equal(
    app.run(
      'connectRowMeta({ connections: [{ type: "credential", id: "c1", status: { status: "needs_auth" } }], methods: [] })',
    ),
    "1 account · sign in required",
  )
  assert.equal(
    app.run('connectRowMeta({ connections: [], methods: [{ id: "key", type: "key" }] })'),
    "API key",
  )
  assert.equal(
    app.run('connectRowMeta({ connections: [], methods: [{ type: "env", names: ["A", "B"] }] })'),
    "env A, B",
  )
})

test("renderConnect lists integrations and shows connected accounts and methods", () => {
  const app = harness()
  app.run(
    `connectState.open = true
     connectState.integrations = [{
       id: "opencode",
       name: "OpenCode",
       methods: [{ id: "key", type: "key" }, { id: "device", type: "oauth" }],
       connections: [{ type: "credential", id: "cred_1", label: "Personal", method: "oauth" }]
     }]
     connectState.view = "list"
     connectState.search = ""`,
  )
  app.run("renderConnect()")
  const list = app.node("#connect-body").innerHTML
  assert.match(list, /OpenCode/)
  assert.match(list, /data-connect-integration="opencode"/)
  assert.match(list, /1 account/)

  app.run('connectState.integrationID = "opencode"; connectState.view = "detail"; renderConnect()')
  const detail = app.node("#connect-body").innerHTML
  assert.match(detail, /data-connect-credential="cred_1"/)
  assert.match(detail, /Personal/)
  assert.match(detail, /data-connect-method="key"/)
  assert.match(detail, /data-connect-method="device"/)
  assert.match(detail, /active/)
})

/* ---------------------------------- key flow -------------------------------- */

test("runConnectKey posts the key and the form answer, then refreshes the catalogs", async () => {
  const app = harness(async (url, options) => {
    if (url.startsWith("/api/integration") && options.method !== "POST") return { data: [] }
    return ""
  })
  setup(app, keyIntegration, "key")
  await app.run('runConnectKey("sk-test", { region: "us" })')

  const post = app.calls.api.find((entry) => entry.method === "POST")
  assert.equal(
    post.url,
    "/api/integration/deepseek/connect/key?location%5Bdirectory%5D=%2Fproject",
  )
  assert.deepEqual(post.body, { key: "sk-test", answer: { region: "us" } })
  assert.equal(app.calls.refresh, 1)
  assert.deepEqual(app.calls.toasts, [{ message: "Connected DeepSeek", kind: "" }])
  assert.equal(app.run("connectState.open"), false)
})

test("runConnectKey omits an empty form answer and keeps the form after a failure", async () => {
  const app = harness(async () => {
    throw new Error("400 Bad Request: invalid key")
  })
  setup(app, keyIntegration, "key")
  await app.run('runConnectKey("bad", {})')

  const post = app.calls.api.find((entry) => entry.method === "POST")
  assert.deepEqual(post.body, { key: "bad" })
  assert.equal(app.run("connectState.view"), "form")
  assert.equal(app.run("connectState.error"), "400 Bad Request: invalid key")
})

/* --------------------------------- OAuth flow ------------------------------- */

test("startConnectOAuth shows a code field for a code attempt and completes it", async () => {
  const app = harness(async (url, options) => {
    if (url.includes("/connect/oauth") && options.method === "POST") {
      return {
        data: {
          attemptID: "con_1",
          url: "https://example.test/login",
          mode: "code",
          instructions: "Enter code: ABCD",
          time: { created: 1, expires: 2 },
        },
      }
    }
    if (url.startsWith("/api/integration") && options.method !== "POST") return { data: [] }
    return ""
  })
  setup(app, oauthIntegration, "chatgpt-token-sharing")
  await app.run("startConnectOAuth({})")

  const start = app.calls.api.find((entry) => entry.method === "POST")
  assert.equal(start.url, "/api/integration/openai/connect/oauth?location%5Bdirectory%5D=%2Fproject")
  assert.deepEqual(start.body, { methodID: "chatgpt-token-sharing" })
  assert.equal(app.run("connectState.view"), "oauth")
  assert.equal(app.run("connectState.attempt.attemptID"), "con_1")
  assert.equal(app.timers.size, 0)

  const html = app.node("#connect-body").innerHTML
  assert.match(html, /Enter code: ABCD/)
  assert.match(html, /id="connect-code"/)

  app.node("#connect-code").value = "ABCD"
  await app.run("completeConnectOAuth()")
  const complete = app.calls.api.find((entry) => entry.url.includes("/complete"))
  assert.equal(
    complete.url,
    "/api/integration/openai/connect/oauth/con_1/complete?location%5Bdirectory%5D=%2Fproject",
  )
  assert.deepEqual(complete.body, { code: "ABCD" })
  assert.equal(app.calls.toasts[0].message, "Connected OpenAI")
})

test("an automatic OAuth attempt polls until the server reports complete", async () => {
  let status = 0
  const app = harness(async (url, options) => {
    if (url.includes("/connect/oauth") && options.method === "POST") {
      return { data: { attemptID: "con_2", url: "https://example.test", mode: "auto", time: {} } }
    }
    if (url.includes("/connect/oauth/con_2")) {
      status += 1
      return { data: { status: status === 1 ? "pending" : "complete" } }
    }
    if (url.startsWith("/api/integration")) return { data: [] }
    return ""
  })
  setup(app, oauthIntegration, "chatgpt-token-sharing")
  await app.run("startConnectOAuth({})")

  assert.equal(app.timers.size, 1)
  assert.deepEqual(app.timers.delays(), [500])
  await app.timers.run()[0]
  assert.equal(status, 1)
  assert.equal(app.timers.size, 1)
  await app.timers.run()[0]
  assert.equal(status, 2)
  assert.equal(app.calls.toasts[0].message, "Connected OpenAI")
  assert.equal(app.run("connectState.open"), false)
})

test("an automatic OAuth failure returns to the detail view with the message", async () => {
  const app = harness(async (url, options) => {
    if (url.includes("/connect/oauth") && options.method === "POST") {
      return { data: { attemptID: "con_4", url: "https://example.test", mode: "auto", time: {} } }
    }
    if (url.includes("/connect/oauth/con_4")) {
      return { data: { status: "failed", message: "The code expired." } }
    }
    return { data: [] }
  })
  setup(app, oauthIntegration, "chatgpt-token-sharing")
  await app.run("startConnectOAuth({})")
  await app.timers.run()[0]

  assert.equal(app.run("connectState.view"), "detail")
  assert.equal(app.run("connectState.error"), "The code expired.")
  assert.deepEqual(app.calls.toasts.at(-1), { message: "The code expired.", kind: "error" })
})

test("closing the panel cancels a pending OAuth attempt and clears its timer", async () => {
  const app = harness(async (url, options) => {
    if (url.includes("/connect/oauth") && options.method === "POST") {
      return { data: { attemptID: "con_3", url: "https://example.test", mode: "auto", time: {} } }
    }
    return { data: [] }
  })
  setup(app, oauthIntegration, "chatgpt-token-sharing")
  await app.run("startConnectOAuth({})")
  assert.equal(app.timers.size, 1)

  app.run("closeConnect()")
  const cancel = app.calls.api.find((entry) => entry.method === "DELETE")
  assert.equal(
    cancel.url,
    "/api/integration/openai/connect/oauth/con_3?location%5Bdirectory%5D=%2Fproject",
  )
  assert.equal(app.timers.size, 0)
  assert.equal(app.node("#connect-wrap").hidden, true)
})

/* -------------------------------- command flow ------------------------------ */

test("the command flow shows the output and finishes when the command succeeds", async () => {
  let status = 0
  const app = harness(async (url, options) => {
    if (url.includes("/connect/command") && options.method === "POST") {
      return { data: { attemptID: "cmd_1", time: {} } }
    }
    if (url.includes("/connect/command/cmd_1")) {
      status += 1
      if (status === 1) return { data: { status: "pending", message: "starting…\n" } }
      return { data: { status: "complete" } }
    }
    if (url.startsWith("/api/integration")) return { data: [] }
    return ""
  })
  setup(app, commandIntegration, "claude-login")
  await app.run("startConnectCommand()")

  const start = app.calls.api.find((entry) => entry.method === "POST")
  assert.equal(
    start.url,
    "/api/integration/claude-agent/connect/command?location%5Bdirectory%5D=%2Fproject",
  )
  assert.deepEqual(start.body, { methodID: "claude-login" })
  assert.equal(app.run("connectState.view"), "command")

  await app.timers.run()[0]
  assert.equal(app.run("connectState.output"), "starting…\n")
  assert.equal(app.timers.size, 1)

  await app.timers.run()[0]
  assert.equal(app.calls.toasts[0].message, "Connected Claude Agent")
})

/* ------------------------------- account actions ---------------------------- */

test("rename and remove send the credential calls with the account ID", async () => {
  const integration = {
    id: "opencode",
    name: "OpenCode",
    methods: [{ id: "key", type: "key" }],
    connections: [
      { type: "credential", id: "cred_1", label: "Personal", method: "oauth" },
      { type: "credential", id: "cred_2", label: "Work", method: "key" },
    ],
  }
  const app = harness(async (url, options) => {
    if (url.startsWith("/api/integration") && options.method !== "POST") {
      return { data: [integration] }
    }
    return ""
  })
  setup(app, integration, null)
  app.run('connectState.view = "detail"')

  app.run('renameConnectCredential("cred_2")')
  assert.equal(app.run("connectState.view"), "rename")
  assert.equal(app.run("connectState.label"), "Work")
  app.node("#connect-rename").value = "Work account"
  await app.run("saveConnectRename()")
  const patch = app.calls.api.find((entry) => entry.method === "PATCH")
  assert.equal(patch.url, "/api/credential/cred_2")
  assert.deepEqual(patch.body, { label: "Work account" })

  app.run('openDeleteConnectCredential("cred_2")')
  assert.equal(app.run("connectState.view"), "delete")
  await app.run("removeConnectCredential()")
  const remove = app.calls.api.find((entry) => entry.method === "DELETE")
  assert.equal(remove.url, "/api/credential/cred_2")
})

test("activating a second account posts its credential ID", async () => {
  const integration = {
    id: "opencode",
    name: "OpenCode",
    methods: [{ id: "key", type: "key" }],
    connections: [
      { type: "credential", id: "cred_1", label: "Personal", method: "oauth" },
      { type: "credential", id: "cred_2", label: "Work", method: "key" },
    ],
  }
  const app = harness(async (url, options) => {
    if (url.startsWith("/api/integration") && options.method !== "POST") {
      return { data: [integration] }
    }
    return ""
  })
  setup(app, integration, null)
  app.run('connectState.view = "detail"')
  app.run('chooseConnectCredential("cred_2")')
  await Promise.resolve()
  const activate = app.calls.api.find((entry) => entry.method === "POST")
  assert.equal(activate.url, "/api/credential/cred_2/activate")
})

/* --------------------------------- open flow -------------------------------- */

test("openConnect loads integrations, accepts a name argument and opens its only method", async () => {
  const app = harness(async (url, options) => {
    if (url.startsWith("/api/integration")) return { data: [keyIntegration] }
    return { data: [] }
  })
  await app.run('openConnect("deepseek")')

  assert.equal(app.run("connectState.open"), true)
  assert.equal(app.run("connectState.view"), "form")
  assert.equal(app.run("connectState.integrationID"), "deepseek")
  assert.equal(app.run("connectState.methodID"), "key")
  assert.equal(app.node("#connect-search").hidden, true)
})
