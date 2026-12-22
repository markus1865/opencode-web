import test, { afterEach } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { CopilotBackend, COPILOT_PROVIDER, isCopilotId } from "../copilot-backend.mjs"

const fake = fileURLToPath(new URL("./fixtures/fake-acp.mjs", import.meta.url))
const backends = []

function makeBackend(dir = fs.mkdtempSync(path.join(os.tmpdir(), "copilot-backend-test-"))) {
  const backend = new CopilotBackend({
    command: process.execPath,
    args: [fake],
    env: { FAKE_ACP_STORE: path.join(dir, "acp.json") },
    stateFile: path.join(dir, "state.json"),
    sessionDir: path.join(dir, "session-state"),
  })
  const events = []
  backend.on("event", (event) => events.push(event))
  backends.push(backend)
  return { backend, events, dir }
}

afterEach(() => {
  while (backends.length) backends.pop().close()
})

async function waitFor(check, label = "condition") {
  for (let i = 0; i < 200; i += 1) {
    const value = await check()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  throw new Error(`timed out waiting for ${label}`)
}

const idle = (backend, id) => waitFor(() => !backend.activeSessions()[id], "the turn to end")

test("a Copilot session ID is recognised by its prefix", () => {
  assert.equal(isCopilotId("cop_abc"), true)
  assert.equal(isCopilotId("ses_abc"), false)
  assert.equal(isCopilotId(undefined), false)
})

test("status reports a start failure instead of throwing", async () => {
  const backend = new CopilotBackend({ command: "/nonexistent/copilot", stateFile: "/tmp/never.json" })
  const status = await backend.status({ probe: true })
  assert.equal(status.connected, false)
  assert.match(status.error, /Cannot start Copilot CLI/)
  backend.close()
})

test("status finds a missing command without starting anything", async () => {
  const missing = new CopilotBackend({ command: "no-such-copilot-xyz", stateFile: "/tmp/never.json" })
  assert.match((await missing.status()).error, /no-such-copilot-xyz command was not found/)
  const { backend } = makeBackend()
  assert.deepEqual(await backend.status(), { connected: false, error: null })
  assert.equal(backend.connected, false, "the status check did not start Copilot")
  missing.close()
})

test("a chunk that arrives after the turn ended does not create a reply", async () => {
  const { backend } = makeBackend()
  const session = await backend.createSession({})
  await backend.prompt(session.id, { text: "slow please" })
  await backend.interrupt(session.id)
  await idle(backend, session.id)
  const before = (await backend.listMessages(session.id, {})).data.length
  await new Promise((resolve) => setTimeout(resolve, 150))
  const { data } = await backend.listMessages(session.id, {})
  assert.equal(data.length, before)
  assert.ok(!JSON.stringify(data).includes("LATE"), "the late chunk was dropped")
})

test("models come from a real session, are deduplicated, and skip disabled ones", async () => {
  const { backend, events } = makeBackend()
  assert.deepEqual(await backend.models(), [], "asking for models alone starts no session")
  assert.equal(backend.connected, false)
  await backend.createSession({})
  assert.ok(events.some((event) => event.type === "model.updated"))
  const models = await backend.models()
  assert.deepEqual(models.map((model) => model.id), ["fast-1", "deep-2"])
  assert.ok(models.every((model) => model.providerID === COPILOT_PROVIDER && model.type === "chat"))
  assert.deepEqual(models[0].variants, [])
})

test("a prompt streams into an OpenCode-shaped assistant message", async () => {
  const { backend, events } = makeBackend()
  const session = await backend.createSession({ location: { directory: "/work/project" } })
  assert.match(session.id, /^cop_/)
  assert.equal(session.location.directory, "/work/project")
  assert.deepEqual(session.model, { providerID: COPILOT_PROVIDER, id: "fast-1" })

  await backend.prompt(session.id, { text: "say hi" })
  assert.ok(backend.activeSessions()[session.id])
  await idle(backend, session.id)

  const types = events.map((event) => event.type)
  assert.ok(types.includes("session.execution.started"))
  assert.ok(types.includes("session.text.delta"))
  assert.ok(types.includes("session.tool.updated"))
  assert.ok(types.includes("session.execution.succeeded"))

  const { data } = await backend.listMessages(session.id, { order: "desc" })
  const [assistant, user] = data
  assert.equal(user.type, "user")
  assert.equal(user.text, "say hi")
  assert.equal(assistant.type, "assistant")
  assert.deepEqual(assistant.content.map((part) => part.type), ["reasoning", "tool", "text"])
  assert.equal(assistant.content[0].text, "thinking it over")
  assert.ok(assistant.content[0].time.completed)
  const tool = assistant.content[1]
  assert.equal(tool.name, "bash")
  assert.equal(tool.state.status, "completed")
  assert.deepEqual(tool.state.input, { command: "echo hi" })
  assert.equal(tool.state.content[0].text, "hi\n")
  assert.ok(tool.time.completed)
  assert.equal(assistant.content[2].text, "Done.")
  assert.deepEqual(assistant.tokens, { input: 4990, output: 7, reasoning: 3, cache: { read: 0, write: 0 } })
  assert.equal(assistant.finish, "stop", "end_turn is hidden like OpenCode's stop")

  const models = await backend.models()
  assert.equal(models[0].limit.context, 128000)
})

test("Copilot edit diffs remain available in tool metadata", async () => {
  const { backend } = makeBackend()
  const session = await backend.createSession({ location: { directory: "/work/project" } })
  await backend.prompt(session.id, { text: "edit diff" })
  await idle(backend, session.id)
  const { data } = await backend.listMessages(session.id, { type: "assistant" })
  const edit = data[0].content.find((part) => part.name === "edit")
  assert.deepEqual(edit.state.metadata.files, [{ file: "/outside/file.txt", oldText: "old", newText: "new" }])
})

test("a busy session rejects another prompt and an empty prompt is refused", async () => {
  const { backend } = makeBackend()
  const session = await backend.createSession({})
  await assert.rejects(backend.prompt(session.id, { text: "  " }), { status: 400 })
  await backend.prompt(session.id, { text: "slow please" })
  await assert.rejects(backend.prompt(session.id, { text: "again" }), { status: 409 })
  await assert.rejects(backend.prompt(session.id, { text: "queued", delivery: "queue" }), { status: 409 })
  await backend.interrupt(session.id)
  await idle(backend, session.id)
})

test("interrupt ends the turn as interrupted", async () => {
  const { backend, events } = makeBackend()
  const session = await backend.createSession({})
  await backend.prompt(session.id, { text: "slow please" })
  await backend.interrupt(session.id)
  await idle(backend, session.id)
  assert.ok(events.some((event) => event.type === "session.execution.interrupted"))
  assert.ok(!events.some((event) => event.type === "session.execution.succeeded"))
})

test("a permission request waits for the browser and maps the decision to an option", async () => {
  for (const [decision, expectTool] of [["once", "completed"], ["always", "completed"], ["reject", "error"]]) {
    const { backend, events } = makeBackend()
    const session = await backend.createSession({ location: { directory: "/work/p" } })
    await backend.prompt(session.id, { text: "needs permission" })
    const [permission] = await waitFor(() => {
      const list = backend.pendingPermissions(session.id)
      return list.length ? list : null
    }, "a permission request")
    assert.equal(permission.sessionID, session.id)
    assert.equal(permission.action, "Run echo hi")
    assert.deepEqual(permission.resources, ["echo hi"])
    assert.equal(permission.options, undefined)
    assert.ok(events.some((event) => event.type === "permission.asked"))
    assert.equal(backend.pendingPermissions().length, 1)

    backend.replyPermission(session.id, permission.id, decision)
    assert.equal(backend.pendingPermissions().length, 0)
    await idle(backend, session.id)
    const { data } = await backend.listMessages(session.id, { type: "assistant" })
    assert.equal(data[0].content.find((part) => part.type === "tool").state.status, expectTool)
    assert.ok(events.some((event) => event.type === "permission.replied"))
    assert.throws(() => backend.replyPermission(session.id, permission.id, "once"), { status: 404 })
    backend.close()
  }
})

test("interrupting a turn cancels its pending permission", async () => {
  const { backend, events } = makeBackend()
  const session = await backend.createSession({})
  await backend.prompt(session.id, { text: "needs permission" })
  await waitFor(() => backend.pendingPermissions(session.id).length, "a permission request")
  await backend.interrupt(session.id)
  assert.equal(backend.pendingPermissions(session.id).length, 0)
  assert.ok(events.some((event) => event.type === "permission.replied"))
  await idle(backend, session.id)
})

test("a restarted backend lists the session and replays its history", async () => {
  const first = makeBackend()
  const session = await first.backend.createSession({ location: { directory: "/work/restart" } })
  await first.backend.prompt(session.id, { text: "remember this" })
  await idle(first.backend, session.id)
  first.backend.close()

  const second = makeBackend(first.dir)
  const listed = await second.backend.listSessions({ limit: "10" })
  assert.deepEqual(listed.map((item) => item.id), [session.id])
  assert.equal(listed[0].title, "remember this")
  assert.equal(listed[0].location.directory, "/work/restart")
  assert.equal(listed[0].backend, "copilot")

  const { data } = await second.backend.listMessages(session.id, { order: "desc" })
  assert.deepEqual(data.map((message) => message.type), ["assistant", "user"])
  assert.equal(data[1].text, "remember this")
  assert.equal(data[0].content.find((part) => part.type === "tool").state.status, "completed")
  assert.ok(data[1].time.created < data[0].time.created)

  await second.backend.prompt(session.id, { text: "and again" })
  await idle(second.backend, session.id)
  const after = await second.backend.listMessages(session.id, { order: "asc" })
  assert.deepEqual(after.data.map((message) => message.type), ["user", "assistant", "user", "assistant"])
})

test("message listing filters by type, orders, and pages with a cursor", async () => {
  const { backend } = makeBackend()
  const session = await backend.createSession({})
  for (const text of ["one", "two"]) {
    await backend.prompt(session.id, { text })
    await idle(backend, session.id)
  }
  const users = await backend.listMessages(session.id, { type: "user", order: "desc", limit: "1" })
  assert.equal(users.data.length, 1)
  assert.equal(users.data[0].text, "two")
  assert.ok(users.cursor.next)
  const older = await backend.listMessages(session.id, { type: "user", cursor: users.cursor.next, limit: "1" })
  assert.equal(older.data[0].text, "one")
  assert.equal(older.cursor.next, null)
  const asc = await backend.listMessages(session.id, { order: "asc" })
  assert.deepEqual(asc.data.map((message) => message.type), ["user", "assistant", "user", "assistant"])
  const single = await backend.getMessage(session.id, asc.data[1].id)
  assert.equal(single.id, asc.data[1].id)
  await assert.rejects(backend.getMessage(session.id, "msg_missing"), { status: 404 })
})

test("session discovery follows more than ten Copilot pages", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "copilot-pages-test-"))
  const sessions = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [
    `page-${index}`, { cwd: "/work", title: `Title ${index}`, updatedAt: new Date().toISOString(), history: [{ role: "user", text: "hello" }] },
  ]))
  fs.writeFileSync(path.join(dir, "acp.json"), JSON.stringify(sessions))
  const backend = new CopilotBackend({
    command: process.execPath, args: [fake],
    env: { FAKE_ACP_STORE: path.join(dir, "acp.json"), FAKE_ACP_PAGE_SIZE: "1" },
    stateFile: path.join(dir, "state.json"), sessionDir: path.join(dir, "session-state"),
  })
  backends.push(backend)
  assert.equal((await backend.listSessions({ archived: "false" })).length, 12)
})

test("rename, archive, restore and delete keep their state across restarts", async () => {
  const first = makeBackend()
  const session = await first.backend.createSession({})
  await first.backend.prompt(session.id, { text: "keep me" })
  await idle(first.backend, session.id)

  const renamed = await first.backend.updateSession(session.id, { title: "My title" })
  assert.equal(renamed.title, "My title")
  await first.backend.updateSession(session.id, { archived: true })
  assert.deepEqual((await first.backend.listSessions({ archived: "false" })).map((item) => item.id), [])
  const archived = await first.backend.listSessions({ archived: "true" })
  assert.equal(archived[0].id, session.id)
  assert.ok(archived[0].time.archived)
  assert.equal((await first.backend.listSessions({ search: "my tit" }))[0].id, session.id)
  assert.equal((await first.backend.listSessions({ search: "my tit", archived: "false" })).length, 0)
  first.backend.close()

  const second = makeBackend(first.dir)
  assert.equal((await second.backend.listSessions({ archived: "true" }))[0].title, "My title")
  await second.backend.updateSession(session.id, { archived: false })
  assert.equal((await second.backend.listSessions({ archived: "false" })).length, 1)
  assert.equal((await second.backend.listSessions({ search: "my tit" })).length, 1)
  assert.equal((await second.backend.listSessions({ search: session.id.toUpperCase().slice(0, 10) })).length, 1)
  assert.equal((await second.backend.listSessions({ search: "nomatch" })).length, 0)

  await second.backend.deleteSession(session.id)
  assert.deepEqual(await second.backend.listSessions({}), [])
  await assert.rejects(second.backend.getSession(session.id), { status: 404 })
})

function sessionFolder(dir, id) {
  const folder = path.join(dir, "session-state", id.slice(4))
  fs.mkdirSync(path.join(folder, "checkpoints"), { recursive: true })
  fs.writeFileSync(path.join(folder, "events.jsonl"), "{}\n")
  return folder
}

test("delete removes the session folder from Copilot's session store and nothing else", async () => {
  const { backend, dir, events } = makeBackend()
  const keep = await backend.createSession({})
  const gone = await backend.createSession({})
  for (const session of [keep, gone]) {
    await backend.prompt(session.id, { text: "hello" })
    await idle(backend, session.id)
  }
  const keepFolder = sessionFolder(dir, keep.id)
  const goneFolder = sessionFolder(dir, gone.id)
  await backend.deleteSession(gone.id)
  assert.equal(fs.existsSync(goneFolder), false, "the deleted session's folder is gone")
  assert.equal(fs.existsSync(keepFolder), true, "the other session's folder stays")
  assert.equal(fs.existsSync(path.join(dir, "session-state")), true, "the store itself stays")
  assert.ok(events.some((event) => event.type === "session.deleted" && event.data.sessionID === gone.id))
  assert.deepEqual((await backend.listSessions({})).map((item) => item.id), [keep.id])
  await assert.rejects(backend.prompt(gone.id, { text: "again" }), { status: 404 })
})

test("deleting a session that is replying stops the reply first", async () => {
  const { backend, dir, events } = makeBackend()
  const session = await backend.createSession({})
  const folder = sessionFolder(dir, session.id)
  await backend.prompt(session.id, { text: "slow please" })
  await backend.deleteSession(session.id)
  assert.equal(fs.existsSync(folder), false)
  assert.ok(events.some((event) => event.type === "session.execution.interrupted"))
  assert.deepEqual(backend.activeSessions(), {})
})

test("deleting a session without a folder still succeeds", async () => {
  const { backend } = makeBackend()
  const session = await backend.createSession({})
  await backend.prompt(session.id, { text: "hello" })
  await idle(backend, session.id)
  assert.equal(await backend.deleteSession(session.id), true)
})

test("moving a session starts a new one in the directory and drops the old one only when empty", async () => {
  const { backend } = makeBackend()
  const empty = await backend.createSession({ location: { directory: "/work/a" } })
  const moved = await backend.moveSession(empty.id, { directory: "/work/b" })
  assert.equal(moved.location.directory, "/work/b")
  assert.deepEqual((await backend.listSessions({})).map((item) => item.id), [moved.id])

  await backend.prompt(moved.id, { text: "hello" })
  await idle(backend, moved.id)
  const next = await backend.moveSession(moved.id, { directory: "/work/c" })
  const ids = (await backend.listSessions({})).map((item) => item.id)
  assert.deepEqual(ids.sort(), [moved.id, next.id].sort())
})

test("moving a session needs an absolute directory", async () => {
  const { backend } = makeBackend()
  const session = await backend.createSession({})
  await assert.rejects(backend.moveSession(session.id, { directory: "relative" }), { status: 400 })
})

test("switching the model needs a Copilot model", async () => {
  const { backend, events } = makeBackend()
  const session = await backend.createSession({ model: { providerID: COPILOT_PROVIDER, id: "deep-2" } })
  assert.equal(session.model.id, "deep-2")
  const result = await backend.setModel(session.id, { model: { providerID: COPILOT_PROVIDER, id: "fast-1" } })
  assert.equal(result.model.id, "fast-1")
  assert.equal((await backend.getSession(session.id)).model.id, "fast-1")
  assert.ok(events.some((event) => event.type === "session.model.selected"))
  await assert.rejects(backend.setModel(session.id, { model: { providerID: "anthropic", id: "claude" } }), { status: 400 })
})

test("routes answer session requests and refuse features Copilot lacks", async () => {
  const { backend } = makeBackend()
  const session = await backend.createSession({})
  const call = (method, rest, body, query) =>
    backend.route({ method, pathname: `/api/session/${session.id}${rest}`, body, query })

  assert.equal((await call("GET", "")).json.data.id, session.id)
  assert.equal((await call("POST", "/prompt", { text: "go" })).status, 200)
  await idle(backend, session.id)
  assert.equal((await call("GET", "/message", undefined, { type: "user", order: "desc", limit: "1" })).json.data.length, 1)
  assert.deepEqual((await call("GET", "/permission")).json, { data: [] })
  for (const rest of ["/form", "/inbox", "/diff"]) assert.deepEqual((await call("GET", rest)).json, { data: [] })
  for (const [method, rest] of [["POST", "/agent"], ["POST", "/fork"], ["POST", "/compact"], ["POST", "/command"], ["POST", "/revert/stage"], ["DELETE", "/revert"]]) {
    await assert.rejects(call(method, rest, {}), (error) => error.status === 400 && /Copilot CLI sessions/.test(error.message))
  }
  await assert.rejects(backend.route({ method: "GET", pathname: "/api/session/cop_missing" }), { status: 404 })
  assert.equal(await backend.route({ method: "GET", pathname: "/api/session/ses_other" }), null)
})

test("image attachments become ACP image blocks and links stay links", async () => {
  const { backend, dir } = makeBackend()
  const session = await backend.createSession({})
  await backend.prompt(session.id, {
    text: "look",
    files: [
      { uri: "data:image/png;base64,AAAA", name: "pic.png" },
      { uri: "file:///work/readme.md", name: "readme.md" },
    ],
  })
  await idle(backend, session.id)
  const stored = JSON.parse(fs.readFileSync(path.join(dir, "acp.json"), "utf8"))
  const text = Object.values(stored)[0].history[0].text
  assert.equal(text, "look [image] [resource_link]")
})

test("a failed prompt ends the turn once and shows the error in the reply", async () => {
  const { backend, events } = makeBackend()
  const session = await backend.createSession({})
  await backend.prompt(session.id, { text: "fail please" })
  await idle(backend, session.id)
  const ends = events.filter((event) => event.type.startsWith("session.execution.") && event.type !== "session.execution.started")
  assert.deepEqual(ends.map((event) => event.type), ["session.execution.failed"])
  const { data } = await backend.listMessages(session.id, { type: "assistant" })
  assert.equal(data[0].finish, "failed")
  assert.match(data[0].content.at(-1).text, /Copilot CLI error:.*Not logged in/)
  await backend.prompt(session.id, { text: "works now" })
  await idle(backend, session.id)
})

test("a Copilot crash mid-reply fails the turn once and the next prompt restarts it", async () => {
  const { backend, events } = makeBackend()
  const session = await backend.createSession({})
  await backend.prompt(session.id, { text: "crash now" })
  await idle(backend, session.id)
  await new Promise((resolve) => setTimeout(resolve, 100))
  const ends = events.filter((event) => /^session\.execution\.(failed|succeeded|interrupted)$/.test(event.type))
  assert.equal(ends.length, 1, "exactly one end event")
  assert.equal(ends[0].type, "session.execution.failed")
  assert.equal(backend.connected, false)
  const fresh = await backend.createSession({})
  await backend.prompt(fresh.id, { text: "hello again" })
  await idle(backend, fresh.id)
  assert.equal(backend.connected, true)
})

test("the permission mode auto-approves matching requests and is remembered", async () => {
  const { backend, dir } = makeBackend()
  assert.equal(backend.permissionMode, "ask")
  assert.throws(() => backend.setPermissionMode("nope"), { status: 400 })

  backend.setPermissionMode("edits")
  const session = await backend.createSession({})
  await backend.prompt(session.id, { text: "needs permission" })
  await waitFor(() => backend.pendingPermissions(session.id).length, "an unmatched request still asks")

  backend.setPermissionMode("all")
  assert.equal(backend.pendingPermissions(session.id).length, 0, "switching to all answers the waiting request")
  await idle(backend, session.id)

  await backend.prompt(session.id, { text: "needs permission again" })
  await idle(backend, session.id)
  assert.equal(backend.pendingPermissions().length, 0)
  const { data } = await backend.listMessages(session.id, { type: "assistant" })
  assert.equal(data[0].content.find((part) => part.type === "tool").state.status, "completed")

  const reopened = makeBackend(dir).backend
  assert.equal(reopened.permissionMode, "all")
})

test("a failed permission mode save leaves the previous mode active", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "copilot-mode-test-"))
  const blocker = path.join(dir, "blocker")
  fs.writeFileSync(blocker, "")
  try {
    const backend = new CopilotBackend({ stateFile: path.join(blocker, "state.json") })
    backends.push(backend)
    assert.throws(() => backend.setPermissionMode("all"), /Could not save the Copilot permission mode/)
    assert.equal(backend.permissionMode, "ask")
  } finally {
    fs.unlinkSync(blocker)
    fs.rmdirSync(dir)
  }
})
