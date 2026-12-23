import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import { escapeHtml } from "../public/lib.js"
import { backendHelpers } from "./backend-helpers.mjs"

const source = fs.readFileSync(
  new URL("../public/js/parts/08-composer.js", import.meta.url),
  "utf8",
)

const plain = (value) => JSON.parse(JSON.stringify(value))

function harness(handler = async () => ({})) {
  const nodes = new Map()
  const $ = (selector) => {
    if (!nodes.has(selector)) {
      nodes.set(selector, {
        hidden: true,
        value: "",
        disabled: false,
        title: "",
        innerHTML: "",
        textContent: "",
        style: {},
        scrollHeight: 0,
        focused: false,
        focus() {
          this.focused = true
        },
        querySelector() {
          return null
        },
        addEventListener() {},
      })
    }
    return nodes.get(selector)
  }
  const state = {
    sessions: [{ id: "session-a", location: { directory: "/project/a" } }],
    currentId: "session-a",
    busy: false,
    revert: null,
    attachments: [],
    mentions: [],
    skillMentions: [],
    queueItems: [],
    recentDirs: [],
    lastModel: null,
    lastUser: null,
    query: "",
    awayMode: "off",
  }
  const calls = {
    api: [],
    events: [],
    toasts: [],
    busy: [],
    remembered: [],
    dirs: [],
    models: [],
    reload: [],
    lastUser: [],
    queue: [],
    loadSessions: [],
    selectSession: [],
    mentions: [],
    skills: [],
    closeMenu: 0,
    timers: [],
    clearSearch: 0,
  }
  const api = async (url, options = {}) => {
    const entry = {
      url,
      method: options.method || "GET",
      body: options.body ? JSON.parse(options.body) : null,
    }
    calls.api.push(entry)
    calls.events.push(`api ${entry.method} ${url}`)
    return handler(url, options)
  }
  const context = vm.createContext({
    state,
    $,
    api,
    config: { maxAttachmentBytes: 20 * 1024 * 1024 },
    esc: escapeHtml,
    collectMentions: () => [],
    collectSkillMentions: () => [],
    setBusy: (...args) => calls.busy.push(args),
    rememberPrompt: (text) => calls.remembered.push(text),
    rememberDir: (directory) => calls.dirs.push(directory),
    rememberModel: (model) => calls.models.push(model),
    currentModel: () => null,
    closePromptMenu: () => {
      calls.closeMenu += 1
    },
    scheduleReload: (delay) => calls.reload.push(delay),
    toast: (message, kind = "") => calls.toasts.push({ message, kind }),
    clearSearch: () => {
      calls.clearSearch += 1
    },
    focusPrompt: () => $("#input").focus(),
    setTimeout: (callback, delay) => {
      calls.timers.push({ callback, delay })
      return calls.timers.length
    },
    clearTimeout: () => {},
    URLSearchParams,
  })
  vm.runInContext(`${backendHelpers}\n${source}`, context)
  context.loadLastUser = (...args) => {
    calls.lastUser.push(args)
    return Promise.resolve()
  }
  context.loadQueue = async (sessionID) => {
    calls.queue.push(sessionID)
  }
  context.loadSessions = async (select) => {
    calls.loadSessions.push(select)
  }
  context.selectSession = async (sessionID) => {
    calls.selectSession.push(sessionID)
    state.currentId = sessionID
  }
  const app = {
    context,
    state,
    $,
    calls,
    run: (code) => vm.runInContext(code, context),
    stub(name, value) {
      context[name] = value
      return app
    },
  }
  return app
}

test("creating a session focuses its prompt after selection", async () => {
  const app = harness(async () => ({ id: "session-new" }))
  assert.equal(await app.run("createSession()"), "session-new")
  assert.equal(app.state.currentId, "session-new")
  assert.equal(app.$("#input").focused, true)
})

test("creating a session does not steal focus after another session is selected", async () => {
  const app = harness(async () => ({ id: "session-new" }))
  app.stub("selectSession", async () => { app.state.currentId = "session-other" })
  await app.run("createSession()")
  assert.equal(app.$("#input").focused, false)
})

test("send creates a session first when none is current", async () => {
  const app = harness()
  app.state.currentId = null
  app.state.sessions = []
  app.$("#input").value = "Start a session"
  app.stub("createSession", async () => {
    app.calls.events.push("createSession")
    app.state.currentId = "session-new"
    app.state.sessions.push({
      id: "session-new",
      location: { directory: "/project/new" },
    })
    return "session-new"
  })
  await app.run("send()")

  assert.deepEqual(
    app.calls.events.filter((event) => event === "createSession" || event.startsWith("api ")),
    ["createSession", "api POST /api/session/session-new/prompt"],
  )
  assert.deepEqual(app.calls.api[0].body, { text: "Start a session" })
  assert.deepEqual(app.calls.dirs, ["/project/new"])
})

test("send posts the exact text, attachments, mentions and skills", async () => {
  const app = harness()
  const mention = {
    uri: "file:///project/app.js",
    name: "app.js",
    mention: { start: 4, end: 12, text: "@app.js" },
  }
  const skill = { id: "release", mention: { start: 17, end: 25, text: "@release" } }
  app.$("#input").value = "  Fix @app.js and @release  "
  app.state.attachments = [
    { uri: "data:image/png;base64,AAA", name: "shot.png", mime: "image/png" },
  ]
  app.stub("collectMentions", (text) => {
    app.calls.mentions.push(text)
    return [mention]
  })
  app.stub("collectSkillMentions", (text) => {
    app.calls.skills.push(text)
    return [skill]
  })
  await app.run("send()")

  assert.deepEqual(app.calls.api[0].body, {
    text: "Fix @app.js and @release",
    files: [
      { uri: "data:image/png;base64,AAA", name: "shot.png" },
      mention,
    ],
    skills: [skill],
  })
  assert.deepEqual(app.calls.mentions, ["Fix @app.js and @release"])
  assert.deepEqual(app.calls.skills, ["Fix @app.js and @release"])
  assert.equal("delivery" in app.calls.api[0].body, false)
})

test("away modes add distinct guidance to sent prompts without changing prompt history", async () => {
  for (const mode of ["safe", "risky"]) {
    const app = harness()
    app.state.awayMode = mode
    app.$("#input").value = "Review the code"
    await app.run("send()")

    assert.match(app.calls.api[0].body.text, new RegExp(`\\[OpenCode Web ${mode} away mode\\]`))
    assert.notEqual(app.calls.api[0].body.text, "Review the code")
    assert.deepEqual(app.calls.remembered, ["Review the code"])
  }
})

test("away guidance is not duplicated when an away prompt is edited or mode is turned off", () => {
  const app = harness()
  const original = "Fix the issue"
  app.state.awayMode = "safe"
  const safe = app.run(`promptWithAwayMode(${JSON.stringify(original)})`)
  app.state.awayMode = "risky"
  const risky = app.run(`promptWithAwayMode(${JSON.stringify(safe)})`)
  assert.equal((risky.match(/\[OpenCode Web/g) || []).length, 1)
  assert.match(risky, /risky away mode/)
  app.state.awayMode = "off"
  assert.equal(app.run(`promptWithAwayMode(${JSON.stringify(risky)})`), original)
})

test("send commits a staged revert before it posts the prompt", async () => {
  let revertAtPrompt
  const app = harness(async (url) => {
    if (url.endsWith("/prompt")) revertAtPrompt = app.state.revert
    return {}
  })
  app.$("#input").value = "Send after commit"
  app.state.revert = { messageID: "m1" }
  app.stub("commitRevert", async () => {
    app.calls.events.push("commitRevert")
    app.state.revert = null
  })
  await app.run("send()")

  assert.deepEqual(
    app.calls.events.filter(
      (event) => event === "commitRevert" || event.startsWith("api "),
    ),
    ["commitRevert", "api POST /api/session/session-a/prompt"],
  )
  assert.equal(revertAtPrompt, null)
})

test("send clears the prompt and remembers the prompt, directory and model", async () => {
  const app = harness()
  const model = { providerID: "anthropic", id: "claude" }
  app.$("#input").value = "  Ship it  "
  app.state.attachments = [{ uri: "data:image/png;base64,AAA", name: "shot.png" }]
  app.state.mentions = [{ uri: "file:///project/app.js", name: "app.js" }]
  app.state.skillMentions = [{ id: "release", name: "Git Release" }]
  app.stub("currentModel", () => model)
  await app.run("send()")

  assert.equal(app.$("#input").value, "")
  assert.deepEqual(plain(app.state.attachments), [])
  assert.deepEqual(plain(app.state.mentions), [])
  assert.deepEqual(plain(app.state.skillMentions), [])
  assert.deepEqual(app.calls.remembered, ["Ship it"])
  assert.deepEqual(app.calls.dirs, ["/project/a"])
  assert.deepEqual(app.calls.models, [model])
  assert.equal(app.calls.closeMenu, 1)
  assert.deepEqual(app.calls.busy, [[true]])
  assert.deepEqual(app.calls.lastUser, [[]])
  assert.deepEqual(app.calls.reload, [200])
  assert.equal(app.$("#attachments").innerHTML, "")
  assert.equal(app.$("#send").disabled, true)
})

test("send('queue') while busy marks the prompt and loads the queue later", async () => {
  const app = harness()
  app.state.busy = true
  app.$("#input").value = "Later"
  await app.run('send("queue")')

  assert.deepEqual(app.calls.api[0].body, { text: "Later", delivery: "queue" })
  assert.deepEqual(app.calls.toasts, [{ message: "Queued", kind: "" }])
  assert.equal(app.calls.timers.length, 1)
  assert.equal(app.calls.timers[0].delay, 250)
  app.calls.timers[0].callback()
  assert.deepEqual(app.calls.queue, ["session-a"])
  assert.deepEqual(app.calls.reload, [200])
})

test("send keeps the input and attachments when the prompt fails", async () => {
  const app = harness(async (url) => {
    if (url.endsWith("/prompt")) throw new Error("prompt offline")
    return {}
  })
  const attachment = {
    uri: "data:image/png;base64,KEEP",
    name: "keep.png",
    mime: "image/png",
  }
  const mention = { uri: "file:///project/keep.js", name: "keep.js" }
  app.$("#input").value = "Keep this"
  app.state.attachments = [attachment]
  app.state.mentions = [mention]
  await app.run("send()")

  assert.deepEqual(app.calls.toasts, [{ message: "prompt offline", kind: "error" }])
  assert.equal(app.$("#input").value, "Keep this")
  assert.deepEqual(plain(app.state.attachments), [attachment])
  assert.deepEqual(plain(app.state.mentions), [mention])
  assert.equal(app.$("#send").disabled, false)
})

test("createSession retries without a location and selects the new session", async () => {
  let attempt = 0
  const model = { providerID: "anthropic", id: "claude" }
  const app = harness(async () => {
    attempt += 1
    if (attempt === 1) throw new Error("404 not found")
    return { data: { id: "session-b", location: { directory: "/project/default" } } }
  })
  app.state.sessions = [
    { id: "session-a", location: { directory: "/project/a" }, model },
  ]
  const id = await app.run("createSession()")

  assert.equal(id, "session-b")
  assert.equal(app.calls.api.length, 2)
  assert.deepEqual(app.calls.api[0].body, {
    location: { directory: "/project/a" },
    model,
  })
  assert.deepEqual(app.calls.api[1].body, { model })
  assert.deepEqual(app.calls.toasts, [
    {
      message: "Directory /project/a is not available. Using the default directory.",
      kind: "error",
    },
  ])
  assert.deepEqual(app.calls.dirs, ["/project/default"])
  assert.deepEqual(app.calls.models, [model])
  assert.deepEqual(app.calls.loadSessions, [false])
  assert.deepEqual(app.calls.selectSession, ["session-b"])
})

for (const backend of ["opencode", "copilot"]) {
  test(`directory picker creates and selects a fresh ${backend} session`, async () => {
    const id = backend === "copilot" ? "cop_new" : "session-new"
    const model = { providerID: backend === "copilot" ? "copilot-cli" : "anthropic", id: "model" }
    const app = harness(async (url) => {
      if (url === "/picker/directory") return { data: { directory: "/picked" } }
      assert.equal(url, "/api/session", "switching must create, not move, a session")
      return { data: { id, location: { directory: "/picked" } } }
    })
    const previous = app.state.sessions[0]
    previous.model = model
    app.state.backend = backend
    app.state.copilot = { available: true }
    for (const name of [
      "loadCommands", "loadSkills", "loadAgents", "loadVcs",
      "loadMcp", "loadWorktrees", "updateHeader", "focusPrompt",
    ]) {
      app.stub(name, () => {})
    }
    app.stub("selectSession", async (sessionID) => {
      app.calls.selectSession.push(sessionID)
      app.state.currentId = sessionID
    })
    vm.runInContext(fs.readFileSync(new URL("../public/js/parts/13-workspace.js", import.meta.url), "utf8"), app.context)
    app.run("dirEditing = true")

    await app.run("pickDirectory()")

    assert.equal(app.calls.api.length, 2)
    assert.deepEqual(app.calls.api[1], {
      url: "/api/session",
      method: "POST",
      body: { location: { directory: "/picked" }, model, ...(backend === "copilot" ? { backend } : {}) },
    })
    assert.deepEqual(app.calls.selectSession, [id])
    assert.equal(app.state.currentId, id)
    assert.equal(previous.location.directory, "/project/a")
    assert.deepEqual(app.calls.dirs, ["/picked"])
    assert.equal(app.run("dirEditing"), false)
    assert.equal(app.run("dirBusy"), false)
  })
}

test("createSession restores the latest agent available in the target directory", async () => {
  const app = harness(async (url) => {
    if (url === "/api/session") {
      return { data: { id: "session-new", location: { directory: "/project/a" } } }
    }
    if (url.startsWith("/api/agent?")) {
      return { data: [{ id: "plan", mode: "primary" }, { id: "build", mode: "all" }] }
    }
    return {}
  })
  app.state.sessions.push(
    { id: "session-old", agent: "plan", location: { directory: "/project/a" }, time: { created: 1 } },
    { id: "session-newer", agent: "build", location: { directory: "/project/a" }, time: { created: 2 } },
    { id: "other-dir", agent: "different", location: { directory: "/project/b" }, time: { created: 3 } },
  )

  await app.run("createSession()")

  assert.equal(app.calls.api[1].url, "/api/agent?location%5Bdirectory%5D=%2Fproject%2Fa")
  assert.equal(app.calls.api[2].url, "/api/session/session-new/agent")
  assert.deepEqual(app.calls.api[2].body, { agent: "build" })
})

test("createSession leaves the default agent when the previous agent is unavailable", async () => {
  const app = harness(async (url) => {
    if (url === "/api/session") {
      return { data: { id: "session-new", location: { directory: "/project/a" } } }
    }
    if (url.startsWith("/api/agent?")) return { data: [{ id: "build", mode: "primary" }] }
    return {}
  })
  app.state.sessions[0].agent = "removed-agent"

  await app.run("createSession()")

  assert.equal(app.calls.api.length, 2)
  assert.equal(app.calls.api[1].url, "/api/agent?location%5Bdirectory%5D=%2Fproject%2Fa")
})

test("renderQueue escapes text and shows edit, delivery and cancel actions", () => {
  const app = harness()
  app.state.queueItems = [
    {
      id: "u1",
      type: "user",
      delivery: "steer",
      payload: { text: "hello <b> & bye" },
    },
    { id: "a2", type: "assistant", payload: {} },
  ]
  app.run("renderQueue()")

  const html = app.$("#queue").innerHTML
  assert.equal(app.$("#queue").hidden, false)
  assert.ok(html.includes("queued · 2"))
  assert.ok(html.includes('<span class="queue-kind">steer</span>'))
  assert.ok(
    html.includes(
      '<span class="queue-text" title="hello &lt;b&gt; &amp; bye">hello &lt;b&gt; &amp; bye</span>',
    ),
  )
  assert.ok(html.includes('data-queue-edit="u1">edit</button>'))
  assert.ok(
    html.includes('data-queue-delivery="u1" title="Make this queue">→queue</button>'),
  )
  assert.ok(html.includes('data-queue-cancel="u1" title="Cancel">×</button>'))
  assert.ok(html.includes('<span class="queue-kind">queue</span>'))
  assert.ok(
    html.includes('data-queue-delivery="a2" title="Make this steer">→steer</button>'),
  )
  assert.equal(html.includes('data-queue-edit="a2"'), false)
  assert.equal(html.includes("hello <b> & bye"), false)
})

test("cancelQueueItem deletes the item and can move it back to the prompt", async () => {
  const app = harness()
  app.state.queueItems = [
    { id: "i1", type: "user", delivery: "queue", payload: { text: "First" } },
    { id: "i2", type: "user", delivery: "queue", payload: { text: "Second" } },
  ]
  app.run("renderQueue()")
  await app.run('cancelQueueItem("i1")')

  assert.deepEqual(
    app.calls.api.map((call) => `${call.method} ${call.url}`),
    ["DELETE /api/session/session-a/inbox/i1"],
  )
  assert.deepEqual(
    plain(app.state.queueItems.map((item) => item.id)),
    ["i2"],
  )
  assert.equal(app.$("#queue").innerHTML.includes('data-inbox="i2"'), true)
  assert.equal(app.$("#queue").innerHTML.includes("First"), false)

  await app.run('cancelQueueItem("i2", true)')
  assert.equal(app.$("#input").value, "Second")
  assert.equal(app.$("#input").focused, true)
  assert.deepEqual(app.state.queueItems, [])
  assert.deepEqual(app.calls.toasts, [{ message: "Moved to the prompt", kind: "" }])
  assert.equal(app.$("#queue").hidden, true)
  assert.equal(app.$("#queue").innerHTML, "")
})

test("changeQueueDelivery switches between queue and steer and reports errors", async () => {
  const app = harness()
  app.state.queueItems = [
    { id: "i1", type: "user", delivery: "queue", payload: { text: "First" } },
  ]
  await app.run('changeQueueDelivery("missing")')
  assert.equal(app.calls.api.length, 0)

  await app.run('changeQueueDelivery("i1")')
  assert.deepEqual(
    app.calls.api.map((call) => `${call.method} ${call.url}`),
    ["PATCH /api/session/session-a/inbox/i1"],
  )
  assert.deepEqual(app.calls.api[0].body, { delivery: "steer" })
  assert.equal(app.state.queueItems[0].delivery, "steer")
  assert.ok(app.$("#queue").innerHTML.includes('title="Make this queue">→queue</button>'))

  const failing = harness(async () => {
    throw new Error("patch failed")
  })
  failing.state.queueItems = [
    { id: "i1", type: "user", delivery: "steer", payload: { text: "First" } },
  ]
  await failing.run('changeQueueDelivery("i1")')
  assert.equal(failing.state.queueItems[0].delivery, "steer")
  assert.deepEqual(failing.calls.toasts, [{ message: "patch failed", kind: "error" }])
})

test("autoGrow toggles both send buttons from the text and attachments", () => {
  const app = harness()
  const input = app.$("#input")
  input.scrollHeight = 300

  app.run("autoGrow()")
  assert.equal(input.style.height, "240px")
  assert.equal(app.$("#send").disabled, true)
  assert.equal(app.$("#queue-send").disabled, true)

  input.value = "   "
  app.run("autoGrow()")
  assert.equal(app.$("#send").disabled, true)

  input.value = "Hi"
  app.run("autoGrow()")
  assert.equal(app.$("#send").disabled, false)
  assert.equal(app.$("#queue-send").disabled, false)

  input.value = "   "
  app.state.attachments = [{ uri: "data:image/png;base64,AAA", name: "shot.png" }]
  app.run("autoGrow()")
  assert.equal(app.$("#send").disabled, false)
  assert.equal(app.$("#queue-send").disabled, false)
})

test("renderAttachments escapes file names and renders skill chips", () => {
  const app = harness()
  app.state.attachments = [
    {
      uri: "data:image/png;base64,AA",
      name: 'p<i>c"&.png',
      mime: "image/png",
    },
    {
      uri: "file:///project/source.js",
      name: "re<script>.js <&>",
      mime: "text/plain",
    },
  ]
  app.state.skillMentions = [{ id: "release", name: 'Git <Release> & "go"' }]
  app.run("renderAttachments()")

  const html = app.$("#attachments").innerHTML
  assert.ok(html.includes('<img src="data:image/png;base64,AA" alt="p&lt;i&gt;c&quot;&amp;.png" />'))
  assert.ok(html.includes('<button data-drop="0" title="Remove">×</button>'))
  assert.ok(
    html.includes(
      '<span class="attachment-name" title="re&lt;script&gt;.js &lt;&amp;&gt;">re&lt;script&gt;.js &lt;&amp;&gt;</span>',
    ),
  )
  assert.ok(html.includes('<button data-drop="1" title="Remove">×</button>'))
  assert.ok(
    html.includes(
      '<span>skill: Git &lt;Release&gt; &amp; &quot;go&quot;</span>',
    ),
  )
  assert.ok(html.includes('<button data-remove-skill="0" title="Remove">×</button>'))
  assert.equal(html.includes("re<script>.js"), false)
})
