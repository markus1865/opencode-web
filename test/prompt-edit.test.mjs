import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import { promptPayload, runBlockedReason } from "../public/lib.js"

const source = fs.readFileSync(
  new URL("../public/js/parts/03-prompt-edit.js", import.meta.url),
  "utf8",
)
const composerSource = fs.readFileSync(
  new URL("../public/js/parts/08-composer.js", import.meta.url),
  "utf8",
)
const awayPromptSource = composerSource.slice(
  composerSource.indexOf("const AWAY_PROMPT_INSTRUCTIONS ="),
  composerSource.indexOf("function autoGrow()"),
)

const plain = (value) => JSON.parse(JSON.stringify(value))
const draft = (text = "Try again") => ({ messageID: "m1", text, files: [] })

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
        selectionStart: 0,
        selectionEnd: 0,
        focused: false,
        focus() {
          this.focused = true
        },
        setSelectionRange(start, end) {
          this.selectionStart = start
          this.selectionEnd = end
        },
        querySelector() {
          return null
        },
      })
    }
    return nodes.get(selector)
  }
  const state = {
    sessions: [{ id: "session-a", location: { directory: "/project/a" } }],
    currentId: "session-a",
    messages: [],
    edit: null,
    editRunning: false,
    busy: false,
    revert: null,
    undoText: "",
    lastUser: null,
    mentions: [],
    skillMentions: [],
    attachments: [],
    skills: [],
    awayMode: "off",
  }
  const apiCalls = []
  const events = []
  const calls = {
    loadMessages: [],
    refresh: [],
    active: 0,
    busy: [],
    remembered: [],
    lastUser: [],
    timeline: [],
    scroll: 0,
    reload: [],
    toasts: [],
    renderAttachments: 0,
    autoGrow: 0,
    closeMenu: 0,
  }
  const api = async (url, options = {}) => {
    apiCalls.push({
      url,
      method: options.method || "GET",
      body: options.body ? JSON.parse(options.body) : null,
    })
    events.push(`api ${options.method || "GET"} ${url}`)
    return handler(url, options)
  }
  const context = vm.createContext({
    state,
    $,
    api,
    document: { querySelector: $ },
    promptPayload,
    runBlockedReason,
    messageById: (id) => state.messages.find((message) => message.id === id),
    loadMessages: async (id) => {
      calls.loadMessages.push(id)
      events.push(`loadMessages ${id}`)
    },
    refreshSession: async (id) => {
      calls.refresh.push(id)
    },
    loadActive: async () => {
      calls.active += 1
    },
    toast: (message, kind = "") => calls.toasts.push({ message, kind }),
    setBusy: (...args) => calls.busy.push(args),
    rememberPrompt: (text) => calls.remembered.push(text),
    loadLastUser: (id) => calls.lastUser.push(id),
    renderTimeline: (force) => calls.timeline.push(force),
    scrollBottom: () => {
      calls.scroll += 1
    },
    scheduleReload: (delay) => calls.reload.push(delay),
    closePromptMenu: () => {
      calls.closeMenu += 1
    },
    renderAttachments: () => {
      calls.renderAttachments += 1
    },
    autoGrow: () => {
      calls.autoGrow += 1
    },
    setTimeout,
    clearTimeout,
  })
  vm.runInContext(awayPromptSource, context)
  vm.runInContext(source, context)
  return {
    context,
    state,
    $,
    apiCalls,
    events,
    calls,
    run: (code) => vm.runInContext(code, context),
  }
}

test("runEdit resets the history, sends the prompt and clears the edit state", async () => {
  const app = harness()
  app.state.messages = [{ id: "m1", type: "user" }]
  app.state.skills = [{ id: "release", name: "Git Release" }]
  app.state.edit = {
    messageID: "m1",
    text: "Hello  world ",
    files: [{ uri: "data:image/png;base64,AAA", name: "a.png", mime: "image/png" }],
    agents: [{ id: "build", name: "Build" }],
    skills: [{ id: "release", name: "Git Release" }],
  }
  await app.run("runEdit()")

  assert.deepEqual(
    app.apiCalls.map((call) => `${call.method} ${call.url}`),
    [
      "POST /api/session/session-a/revert/stage",
      "POST /api/session/session-a/revert/commit",
      "POST /api/session/session-a/prompt",
    ],
  )
  assert.deepEqual(app.apiCalls[0].body, { messageID: "m1", files: false })
  assert.deepEqual(app.apiCalls[2].body, {
    text: "Hello  world",
    files: [{ uri: "data:image/png;base64,AAA", name: "a.png" }],
    agents: [{ id: "build", name: "Build" }],
    skills: [{ id: "release", name: "Git Release" }],
  })
  const loadIndex = app.events.indexOf("loadMessages session-a")
  const promptIndex = app.events.indexOf("api POST /api/session/session-a/prompt")
  assert.ok(loadIndex >= 0 && loadIndex < promptIndex, "messages reload before the prompt")
  assert.equal(app.state.edit, null)
  assert.equal(app.state.editRunning, false)
  assert.equal(app.state.revert, null)
  assert.equal(app.state.undoText, "")
  assert.deepEqual(app.calls.busy, [[true, "session-a"]])
  assert.deepEqual(app.calls.remembered, ["Hello  world "])
  assert.deepEqual(app.calls.lastUser, ["session-a"])
  assert.deepEqual(app.calls.timeline, [true])
  assert.equal(app.calls.scroll, 1)
  assert.deepEqual(app.calls.reload, [200])
  assert.equal(app.$("#undo-bar").hidden, true)
})

test("runEdit applies the selected away mode to the edited prompt", async () => {
  const app = harness()
  app.state.awayMode = "risky"
  app.state.messages = [{ id: "m1", type: "user" }]
  app.state.edit = draft("Keep the change focused")
  await app.run("runEdit()")

  const prompt = app.apiCalls.find((call) => call.url.endsWith("/prompt"))
  assert.match(prompt.body.text, /\[OpenCode Web risky away mode\]/)
  assert.deepEqual(app.calls.remembered, ["Keep the change focused"])
})

test("runEdit reports a failed stage and keeps the run button enabled", async () => {
  const app = harness(async () => {
    throw new Error("stage offline")
  })
  app.state.messages = [{ id: "m1", type: "user" }]
  app.state.edit = draft()
  await app.run("runEdit()")

  assert.equal(app.apiCalls.length, 1)
  assert.equal(app.apiCalls[0].url, "/api/session/session-a/revert/stage")
  assert.deepEqual(app.calls.toasts, [
    { message: "Cannot reset the history: stage offline", kind: "error" },
  ])
  assert.equal(app.calls.loadMessages.length, 0)
  assert.equal(app.state.editRunning, false)
  assert.equal(app.$("[data-edit-run]").disabled, false)
  assert.equal(app.$("[data-edit-run]").title, "Reset the history to this point and run the prompt")
})

test("runEdit deletes the revert and skips the prompt when the commit fails", async () => {
  const app = harness(async (url) => {
    if (url.endsWith("/revert/commit")) throw new Error("commit offline")
    return {}
  })
  app.state.messages = [{ id: "m1", type: "user" }]
  app.state.edit = draft()
  await app.run("runEdit()")

  assert.deepEqual(
    app.apiCalls.map((call) => `${call.method} ${call.url}`),
    [
      "POST /api/session/session-a/revert/stage",
      "POST /api/session/session-a/revert/commit",
      "DELETE /api/session/session-a/revert",
    ],
  )
  assert.equal(app.calls.loadMessages.length, 0)
  assert.deepEqual(app.calls.toasts, [
    { message: "Cannot reset the history: commit offline", kind: "error" },
  ])
  assert.equal(app.state.editRunning, false)
  assert.equal(app.$("[data-edit-run]").disabled, false)
})

test("runEdit keeps the edit open and explains when the prompt fails after the reset", async () => {
  const app = harness(async (url) => {
    if (url.endsWith("/prompt")) throw new Error("network down")
    return {}
  })
  app.state.messages = [{ id: "m1", type: "user" }]
  app.state.edit = draft()
  const open = app.state.edit
  await app.run("runEdit()")
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(app.state.edit, open)
  assert.equal(app.calls.active, 1)
  assert.equal(app.calls.loadMessages.length, 1)
  assert.deepEqual(app.calls.toasts, [
    {
      message: "The history is reset, but the prompt did not send. network down",
      kind: "error",
    },
  ])
  assert.equal(app.state.editRunning, false)
  assert.equal(app.$("[data-edit-run]").disabled, false)
})

test("runEdit needs an edit, a session, an idle run and prompt text or files", async () => {
  const cases = [
    (app) => {
      app.state.edit = null
    },
    (app) => {
      app.state.edit = draft()
      app.state.currentId = null
    },
    (app) => {
      app.state.edit = draft()
      app.state.busy = true
    },
    (app) => {
      app.state.edit = draft("   ")
    },
  ]
  for (const prepare of cases) {
    const app = harness()
    app.state.messages = [{ id: "m1", type: "user" }]
    prepare(app)
    await app.run("runEdit()")
    assert.equal(app.apiCalls.length, 0)
    assert.equal(app.calls.toasts.length, 0)
    assert.equal(app.state.editRunning, false)
  }
})

test("runEdit ignores a second call while the first is in flight", async () => {
  let release
  let apiCount = 0
  const app = harness(() => {
    apiCount += 1
    if (apiCount === 1) {
      return new Promise((resolve) => {
        release = resolve
      })
    }
    return {}
  })
  app.state.messages = [{ id: "m1", type: "user" }]
  app.state.edit = draft()
  const first = app.run("runEdit()")

  assert.equal(app.state.editRunning, true)
  assert.equal(app.$("[data-edit-run]").disabled, true)
  assert.equal(app.$("[data-edit-run]").title, "The prompt is sending. Wait.")
  await app.run("runEdit()")
  assert.equal(app.apiCalls.length, 1)

  release({})
  await first
  assert.equal(app.apiCalls.length, 3)
  assert.equal(app.state.editRunning, false)
  assert.equal(app.state.edit, null)
})

test("stageUndo stops without a session, while busy or after a staged revert", async () => {
  const noSession = harness()
  noSession.state.currentId = null
  await noSession.run("stageUndo()")
  assert.equal(noSession.apiCalls.length, 0)
  assert.equal(noSession.calls.toasts.length, 0)
  assert.equal(noSession.calls.closeMenu, 0)

  const busy = harness()
  busy.state.busy = true
  await busy.run("stageUndo()")
  assert.equal(busy.apiCalls.length, 0)
  assert.equal(busy.calls.closeMenu, 1)
  assert.deepEqual(busy.calls.toasts, [
    { message: "Wait for the run to finish.", kind: "error" },
  ])

  const staged = harness()
  staged.state.revert = { messageID: "m1" }
  await staged.run("stageUndo()")
  assert.equal(staged.apiCalls.length, 0)
  assert.deepEqual(staged.calls.toasts, [
    { message: "A revert is already staged. Press redo to cancel it.", kind: "error" },
  ])
})

test("stageUndo fetches the last user message when the state has none", async () => {
  const message = { id: "m9", text: "From fallback", files: [], skills: [] }
  const app = harness(async () => ({ data: [message] }))
  app.state.lastUser = null
  await app.run("stageUndo()")

  assert.equal(app.apiCalls[0].method, "GET")
  assert.equal(
    app.apiCalls[0].url,
    "/api/session/session-a/message?type=user&order=desc&limit=1",
  )
  assert.deepEqual(app.apiCalls[1].body, { messageID: "m9", files: true })
  assert.equal(app.$("#input").value, "From fallback")
  assert.deepEqual(plain(app.state.revert), { messageID: "m9" })
})

test("stageUndo reports no prompt when the fallback fetch is empty or fails", async () => {
  const handlers = [
    async () => ({ data: [] }),
    async () => {
      throw new Error("offline")
    },
  ]
  for (const handler of handlers) {
    const app = harness(handler)
    app.state.lastUser = null
    await app.run("stageUndo()")
    assert.equal(app.apiCalls.length, 1)
    assert.deepEqual(app.calls.toasts, [{ message: "No prompt to undo.", kind: "error" }])
  }
})

test("stageUndo restores the prompt text, file mentions and skills", async () => {
  const message = {
    id: "m2",
    text: "Fix the build please",
    files: [
      {
        name: "app.js#10-20",
        uri: "file:///project/app.js?rev=1",
        mention: { text: "@app.js#10-20" },
      },
      {
        name: "source.js",
        uri: "file:///wrong.js",
        source: { type: "uri", uri: "file:///source.js" },
        mention: { text: "@source.js" },
      },
      {
        name: "notes.md",
        uri: "file:///notes.md",
        mention: { text: "notes.md" },
      },
      { name: "no-uri.js", mention: { text: "@no-uri.js" } },
    ],
    skills: [{ id: "release", name: "Git Release" }, { name: "No ID" }, null],
  }
  const app = harness()
  app.state.lastUser = message
  await app.run("stageUndo()")

  assert.deepEqual(app.apiCalls[0].body, { messageID: "m2", files: true })
  assert.equal(app.$("#input").value, "Fix the build please")
  assert.equal(app.$("#input").focused, true)
  assert.deepEqual(plain(app.state.mentions), [
    { path: "app.js", uri: "file:///project/app.js", name: "app.js" },
    { path: "source.js", uri: "file:///source.js", name: "source.js" },
  ])
  assert.deepEqual(plain(app.state.skillMentions), [
    { id: "release", name: "Git Release" },
  ])
  assert.deepEqual(app.calls.refresh, ["session-a"])
  assert.deepEqual(app.calls.loadMessages, ["session-a"])
  assert.equal(app.state.undoText, "Fix the build please")
  assert.deepEqual(plain(app.state.revert), { messageID: "m2" })
  assert.equal(app.calls.renderAttachments, 1)
  assert.equal(app.calls.autoGrow, 1)
  assert.equal(app.calls.closeMenu, 1)
  assert.deepEqual(app.calls.toasts, [
    { message: "Undo staged. Edit the prompt, or press redo.", kind: "" },
  ])
  assert.equal(app.$("#undo-bar").hidden, false)
  assert.equal(app.$("#undo-btn").hidden, true)
})

test("redoRevert shows a toast when there is no staged revert", async () => {
  const app = harness()
  app.state.revert = null
  await app.run("redoRevert()")
  assert.equal(app.apiCalls.length, 0)
  assert.deepEqual(app.calls.toasts, [{ message: "No redo to run.", kind: "" }])
})

test("redoRevert clears the input when it still holds the undone text", async () => {
  const app = harness()
  app.state.revert = { messageID: "m1" }
  app.state.undoText = "Old prompt"
  app.state.lastUser = { id: "m1" }
  app.state.mentions = [{ path: "a.js", uri: "file:///a.js", name: "a.js" }]
  app.state.skillMentions = [{ id: "release", name: "Git Release" }]
  app.$("#input").value = "Old prompt"
  await app.run("redoRevert()")

  assert.deepEqual(
    app.apiCalls.map((call) => `${call.method} ${call.url}`),
    ["DELETE /api/session/session-a/revert"],
  )
  assert.equal(app.$("#input").value, "")
  assert.deepEqual(plain(app.state.mentions), [])
  assert.deepEqual(plain(app.state.skillMentions), [])
  assert.equal(app.state.revert, null)
  assert.equal(app.state.undoText, "")
  assert.deepEqual(app.calls.refresh, ["session-a"])
  assert.deepEqual(app.calls.loadMessages, ["session-a"])
  assert.deepEqual(app.calls.lastUser, ["session-a"])
  assert.deepEqual(app.calls.toasts, [{ message: "History restored.", kind: "" }])
  assert.equal(app.$("#undo-bar").hidden, true)
  assert.equal(app.$("#undo-btn").hidden, false)
})

test("redoRevert keeps text that the user typed after the undo", async () => {
  const app = harness()
  app.state.revert = { messageID: "m1" }
  app.state.undoText = "Old prompt"
  app.state.mentions = [{ path: "a.js", uri: "file:///a.js", name: "a.js" }]
  app.$("#input").value = "New draft"
  await app.run("redoRevert()")

  assert.equal(app.$("#input").value, "New draft")
  assert.deepEqual(plain(app.state.mentions), [
    { path: "a.js", uri: "file:///a.js", name: "a.js" },
  ])
  assert.equal(app.calls.renderAttachments, 0)
})

test("commitRevert posts the commit and clears the staged revert", async () => {
  const app = harness()
  app.state.revert = { messageID: "m1" }
  app.state.undoText = "Old prompt"
  await app.run("commitRevert()")

  assert.deepEqual(
    app.apiCalls.map((call) => `${call.method} ${call.url}`),
    ["POST /api/session/session-a/revert/commit"],
  )
  assert.equal(app.apiCalls[0].body, null)
  assert.equal(app.state.revert, null)
  assert.equal(app.state.undoText, "")
  assert.deepEqual(app.calls.refresh, ["session-a"])
  assert.equal(app.$("#undo-bar").hidden, true)
})

test("revertTo deletes a failed commit and rethrows the commit error", async () => {
  const app = harness(async (url) => {
    if (url.endsWith("/revert/commit")) throw new Error("commit offline")
    if (url.endsWith("/revert")) throw new Error("cleanup offline")
    return {}
  })
  await assert.rejects(() => app.run('revertTo("session-a", "m1")'), /commit offline/)

  assert.deepEqual(
    app.apiCalls.map((call) => `${call.method} ${call.url}`),
    [
      "POST /api/session/session-a/revert/stage",
      "POST /api/session/session-a/revert/commit",
      "DELETE /api/session/session-a/revert",
    ],
  )
  assert.deepEqual(app.apiCalls[0].body, { messageID: "m1", files: false })
})
