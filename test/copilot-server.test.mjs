import test, { after, before } from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { createServer } from "../opencodeweb-server.mjs"
import { CopilotBackend } from "../copilot-backend.mjs"

const publicDir = fileURLToPath(new URL("../public", import.meta.url))
const fake = fileURLToPath(new URL("./fixtures/fake-acp.mjs", import.meta.url))
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "copilot-server-test-"))

let mock
let web
let off
let baseUrl
let offUrl
let calls = []
let upstreamDown = false

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
const close = (server) => new Promise((resolve) => server.close(resolve))

before(async () => {
  mock = http.createServer((req, res) => {
    let body = ""
    req.on("data", (chunk) => (body += chunk))
    req.on("end", () => {
      calls.push({ method: req.method, url: req.url, body })
      const url = new URL(req.url, "http://x")
      if (upstreamDown) return res.destroy()
      if (url.pathname === "/api/event") {
        res.writeHead(200, { "content-type": "text/event-stream" })
        res.write('data: {"type":"server.connected","data":{}}\n\n')
        res.write('data: {"type":"sess')
        setTimeout(() => res.write('ion.created","data":{"sessionID":"ses_1"}}\n\n'), 20)
        return
      }
      res.writeHead(200, { "content-type": "application/json" })
      if (url.pathname === "/api/session" && req.method === "GET") {
        return res.end(JSON.stringify({ data: [{ id: "ses_old", title: "OpenCode one", time: { created: 1000, busy: 1000 } }] }))
      }
      if (url.pathname === "/api/session/active") return res.end(JSON.stringify({ data: { ses_old: { type: "busy" } } }))
      if (url.pathname === "/api/model") return res.end(JSON.stringify({ data: [{ id: "claude", providerID: "anthropic" }] }))
      if (url.pathname === "/api/permission/request") return res.end(JSON.stringify({ data: [{ id: "perm_oc", sessionID: "ses_old" }] }))
      res.end(JSON.stringify({ path: req.url, method: req.method, body }))
    })
  })
  await listen(mock)
  const upstreamUrl = `http://127.0.0.1:${mock.address().port}`
  const copilot = new CopilotBackend({
    command: process.execPath,
    args: [fake],
    env: { FAKE_ACP_STORE: path.join(dir, "acp.json") },
    stateFile: path.join(dir, "state.json"),
    sessionDir: path.join(dir, "session-state"),
  })
  web = createServer({ publicDir, upstreamUrl, password: "pw", copilot, pinsFile: path.join(dir, "pins.json") })
  await listen(web)
  baseUrl = `http://127.0.0.1:${web.address().port}`
  off = createServer({ publicDir, upstreamUrl, password: "pw", pinsFile: path.join(dir, "pins2.json") })
  await listen(off)
  offUrl = `http://127.0.0.1:${off.address().port}`
})

after(async () => {
  await close(web)
  await close(off)
  await close(mock)
})

const json = async (url, options) => {
  const response = await fetch(url, options)
  return { status: response.status, body: await response.json() }
}
const post = (url, body, headers = {}) =>
  json(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) })
const settle = async (id) => {
  for (let i = 0; i < 200; i += 1) {
    const { body } = await json(`${baseUrl}/api/session/active`)
    if (!body.data[id]) return
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  throw new Error("the turn did not end")
}

test("backends report Copilot as available without starting it", async () => {
  const { body } = await json(`${baseUrl}/web/backends`)
  assert.equal(body.opencode.available, true)
  assert.equal(body.copilot.available, true)
  assert.equal(body.copilot.connected, false)
  assert.deepEqual(body.backends.map((item) => item.id), ["opencode", "copilot"])
})

test("without a Copilot backend the server reports OpenCode only and keeps proxying", async () => {
  const { body } = await json(`${offUrl}/web/backends`)
  assert.deepEqual(body, {
    backends: [{ id: "opencode", available: true }],
    opencode: { available: true },
    copilot: { available: false, connected: false },
  })
  const list = await json(`${offUrl}/api/session`)
  assert.deepEqual(list.body.data.map((item) => item.id), ["ses_old"])
  const made = await post(`${offUrl}/api/session`, { backend: "copilot" })
  assert.equal(made.status, 200)
  assert.equal(JSON.parse(made.body.body).backend, "copilot")
})

test("a Copilot-only setup reports OpenCode as unavailable", async () => {
  upstreamDown = true
  try {
    const { body } = await json(`${baseUrl}/web/backends`)
    assert.equal(body.opencode.available, false)
    assert.equal(body.copilot.available, true)
    assert.deepEqual(body.backends, [
      { id: "opencode", available: false },
      { id: "copilot", available: true, connected: false },
    ])
  } finally {
    upstreamDown = false
  }
})

test("session creation goes to the chosen backend", async () => {
  calls = []
  const opencode = await post(`${baseUrl}/api/session`, { location: { directory: "/a" }, model: { providerID: "anthropic", id: "claude" } })
  assert.equal(opencode.status, 200)
  assert.equal(calls.length, 1)
  assert.deepEqual(JSON.parse(calls[0].body), { location: { directory: "/a" }, model: { providerID: "anthropic", id: "claude" } })

  calls = []
  const copilot = await post(`${baseUrl}/api/session`, { backend: "copilot", location: { directory: "/work/x" } })
  assert.equal(copilot.status, 200)
  assert.match(copilot.body.data.id, /^cop_/)
  assert.equal(copilot.body.data.location.directory, "/work/x")
  assert.equal(calls.length, 0)

  const byModel = await post(`${baseUrl}/api/session`, { model: { providerID: "copilot-cli", id: "deep-2" } })
  assert.equal(byModel.body.data.model.id, "deep-2")
})

test("a Copilot session runs a prompt and the lists merge both backends", async () => {
  const created = await post(`${baseUrl}/api/session`, { backend: "copilot", location: { directory: "/work/merge" } })
  const id = created.body.data.id
  const prompt = await post(`${baseUrl}/api/session/${id}/prompt`, { text: "hello copilot" })
  assert.equal(prompt.status, 200)
  await settle(id)

  const list = await json(`${baseUrl}/api/session?limit=100&order=desc&archived=false`)
  const ids = list.body.data.map((item) => item.id)
  assert.ok(ids.includes("ses_old"))
  assert.ok(ids.includes(id))
  assert.ok(list.body.data.findIndex((item) => item.id === id) < ids.indexOf("ses_old"), "newer Copilot session sorts first")
  const limited = await json(`${baseUrl}/api/session?limit=1&archived=false`)
  assert.equal(limited.body.data.length, 1)

  const messages = await json(`${baseUrl}/api/session/${id}/message?order=desc&limit=200`)
  assert.equal(messages.body.data[1].text, "hello copilot")
  assert.equal(messages.body.data[0].content.at(-1).text, "Done.")
  const one = await json(`${baseUrl}/api/session/${id}/message/${messages.body.data[0].id}`)
  assert.equal(one.body.data.id, messages.body.data[0].id)
  const info = await json(`${baseUrl}/api/session/${id}`)
  assert.equal(info.body.data.id, id)
})

test("child-session queries do not merge unrelated Copilot sessions", async () => {
  calls = []
  const upstream = await json(`${baseUrl}/api/session?parentID=ses_parent&limit=2&cursor=next`)
  assert.deepEqual(upstream.body.data.map((item) => item.id), ["ses_old"])
  assert.ok(calls.some((call) => call.url.includes("parentID=ses_parent") && call.url.includes("cursor=next")))
  calls = []
  const copilot = await json(`${baseUrl}/api/session?parentID=cop_parent&limit=2`)
  assert.deepEqual(copilot.body, { data: [], cursor: { next: null } })
  assert.equal(calls.length, 0)
})

test("merged session windows follow upstream pages before applying the combined limit", async () => {
  const upstreamItems = [9, 7, 5, 3, 1].map((time) => ({ id: `ses_${time}`, time: { created: time } }))
  const copilotItems = [8, 4].map((time) => ({ id: `cop_${time}`, time: { created: time } }))
  let failNextPage = false
  const upstream = http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost")
    const offset = Number(url.searchParams.get("cursor") || 0)
    if (failNextPage && offset) return res.destroy()
    const size = Math.min(2, Number(url.searchParams.get("limit")))
    const data = upstreamItems.slice(offset, offset + size)
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ data, cursor: { next: offset + size < upstreamItems.length ? String(offset + size) : null } }))
  })
  await listen(upstream)
  const copilot = { listSessions: async ({ limit }) => copilotItems.slice(0, limit), emit() {}, close() {} }
  const server = createServer({ publicDir, upstreamUrl: `http://127.0.0.1:${upstream.address().port}`, copilot, pinsFile: path.join(dir, "window-pins.json") })
  await listen(server)
  try {
    const base = `http://127.0.0.1:${server.address().port}`
    const first = await json(`${base}/api/session?limit=3&order=desc&archived=true`, { headers: { "x-opencode-web-session-window": "1" } })
    assert.deepEqual(first.body.data.map((item) => item.id), ["ses_9", "cop_8", "ses_7"])
    assert.equal(first.body.more, true)
    assert.equal(first.body.cursor, undefined)
    const all = await json(`${base}/api/session?limit=10&order=desc&archived=true`, { headers: { "x-opencode-web-session-window": "1" } })
    assert.deepEqual(all.body.data.map((item) => item.id), ["ses_9", "cop_8", "ses_7", "ses_5", "cop_4", "ses_3", "ses_1"])
    assert.equal(all.body.more, false)
    failNextPage = true
    const failed = await json(`${base}/api/session?limit=10&order=desc&archived=true`, { headers: { "x-opencode-web-session-window": "1" } })
    assert.equal(failed.status, 500)
    assert.match(failed.body.error, /Cannot continue loading/)
  } finally {
    await close(server)
    await close(upstream)
  }
})

test("active sessions, models and permissions merge, and Copilot permissions are answerable", async () => {
  const models = await json(`${baseUrl}/api/model`)
  assert.deepEqual(models.body.data.map((item) => `${item.providerID}/${item.id}`), ["anthropic/claude", "copilot-cli/fast-1", "copilot-cli/deep-2"])

  const created = await post(`${baseUrl}/api/session`, { backend: "copilot", location: { directory: "/work/perm" } })
  const id = created.body.data.id
  await post(`${baseUrl}/api/session/${id}/prompt`, { text: "needs permission" })
  let active
  for (let i = 0; i < 200; i += 1) {
    active = await json(`${baseUrl}/api/session/active`)
    const pending = await json(`${baseUrl}/api/permission/request?location[directory]=${encodeURIComponent("/work/perm")}`)
    if (pending.body.data.some((item) => item.sessionID === id)) break
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  assert.ok(active.body.data.ses_old)
  assert.ok(active.body.data[id])
  const all = await json(`${baseUrl}/api/permission/request`)
  assert.ok(all.body.data.some((item) => item.id === "perm_oc"))
  const other = await json(`${baseUrl}/api/permission/request?location[directory]=${encodeURIComponent("/elsewhere")}`)
  assert.ok(!other.body.data.some((item) => item.sessionID === id))

  const perms = await json(`${baseUrl}/api/session/${id}/permission`)
  assert.equal(perms.body.data.length, 1)
  const reply = await post(`${baseUrl}/api/session/${id}/permission/${perms.body.data[0].id}/reply`, { decision: "once" })
  assert.equal(reply.status, 200)
  await settle(id)
})

test("unsupported actions return a readable error and unknown sessions 404", async () => {
  const created = await post(`${baseUrl}/api/session`, { backend: "copilot" })
  const id = created.body.data.id
  const agent = await post(`${baseUrl}/api/session/${id}/agent`, { agent: "build" })
  assert.equal(agent.status, 400)
  assert.match(agent.body.error, /Agents is not available for Copilot CLI sessions/)
  assert.equal((await json(`${baseUrl}/api/session/cop_missing`)).status, 404)
})

test("cross-origin writes to Copilot routes are rejected", async () => {
  const created = await post(`${baseUrl}/api/session`, { backend: "copilot" }, { origin: "http://evil.example" })
  assert.equal(created.status, 403)
  const id = (await post(`${baseUrl}/api/session`, { backend: "copilot" })).body.data.id
  const prompt = await post(`${baseUrl}/api/session/${id}/prompt`, { text: "x" }, { origin: "http://evil.example" })
  assert.equal(prompt.status, 403)
  const ok = await post(`${baseUrl}/api/session/${id}/prompt`, { text: "x" }, { origin: baseUrl })
  assert.equal(ok.status, 200)
  await settle(id)
  const bad = await fetch(`${baseUrl}/api/session/${id}/prompt`, { method: "POST", body: "{not json" })
  assert.equal(bad.status, 400)
})

test("OpenCode session routes still pass through untouched", async () => {
  calls = []
  const { body } = await json(`${baseUrl}/api/session/ses_old/message?limit=5`)
  assert.equal(body.path, "/api/session/ses_old/message?limit=5")
  assert.equal(calls.length, 1)
})

test("the event stream carries OpenCode events whole and Copilot events", async () => {
  const controller = new AbortController()
  const response = await fetch(`${baseUrl}/api/event`, { signal: controller.signal })
  assert.equal(response.headers.get("content-type"), "text/event-stream")
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ""
  const read = async (until) => {
    while (!until(text)) {
      const { value, done } = await reader.read()
      if (done) break
      text += decoder.decode(value)
    }
  }
  await read((value) => value.includes("ses_1"))
  assert.match(text, /data: \{"type":"server\.connected","data":\{\}\}\n\n/)
  assert.match(text, /data: \{"type":"session\.created","data":\{"sessionID":"ses_1"\}\}\n\n/)

  const id = (await post(`${baseUrl}/api/session`, { backend: "copilot" })).body.data.id
  await read((value) => value.includes(`"sessionID":"${id}"`))
  assert.match(text, new RegExp(`"type":"session\\.created","data":\\{"sessionID":"${id}"\\}`))
  controller.abort()
})

test("an OpenCode outage does not hide Copilot sessions", async () => {
  upstreamDown = true
  try {
    const list = await json(`${baseUrl}/api/session?limit=100&archived=false`)
    assert.equal(list.status, 200)
    assert.ok(list.body.data.length > 0)
    assert.ok(list.body.data.every((item) => item.id.startsWith("cop_")))
  } finally {
    upstreamDown = false
  }
})

test("a slow Copilot start does not delay OpenCode data, and an event asks for a refresh", async () => {
  const { EventEmitter } = await import("node:events")
  const slow = new EventEmitter()
  let calls = 0
  slow.listSessions = () => {
    const wait = calls++ ? 0 : 1800
    return new Promise((resolve) => setTimeout(() => resolve([{ id: "cop_late", time: { busy: 5000 } }]), wait))
  }
  slow.models = () => new Promise((resolve) => setTimeout(() => resolve([{ id: "late", providerID: "copilot-cli" }]), 1800))
  slow.activeSessions = () => ({})
  slow.pendingPermissions = () => []
  slow.status = async () => ({ connected: false, error: null })
  slow.close = () => {}
  const server = createServer({ publicDir, upstreamUrl: `http://127.0.0.1:${mock.address().port}`, password: "pw", copilot: slow, pinsFile: path.join(dir, "pins3.json") })
  await listen(server)
  const url = `http://127.0.0.1:${server.address().port}`
  try {
    const events = []
    slow.on("event", (event) => events.push(event.type))
    const started = Date.now()
    const list = await json(`${url}/api/session?limit=100&archived=false`)
    const models = await json(`${url}/api/model`)
    assert.ok(Date.now() - started < 3500, "both lists waited at most the grace period")
    assert.deepEqual(list.body.data.map((item) => item.id), ["ses_old"])
    assert.deepEqual(models.body.data.map((item) => item.id), ["claude"])
    for (let i = 0; i < 100 && events.length < 2; i += 1) await new Promise((resolve) => setTimeout(resolve, 50))
    assert.deepEqual(events.sort(), ["copilot.sessions.updated", "model.updated"])
    const again = await json(`${url}/api/session?limit=100&archived=false`)
    assert.deepEqual(again.body.data.map((item) => item.id), ["cop_late", "ses_old"])
  } finally {
    await close(server)
  }
})

test("a reset OpenCode event stream ends the plain proxy stream so the browser reconnects", async () => {
  const resetter = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" })
    res.write('data: {"type":"server.connected","data":{}}\n\n')
    setTimeout(() => res.socket.destroy(), 100)
  })
  await listen(resetter)
  const server = createServer({ publicDir, upstreamUrl: `http://127.0.0.1:${resetter.address().port}`, password: "pw", pinsFile: path.join(dir, "pins4.json") })
  await listen(server)
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/event`)
    const reader = response.body.getReader()
    const outcome = await Promise.race([
      (async () => {
        try {
          while (!(await reader.read()).done);
        } catch {
          /* a destroyed stream counts as ended */
        }
        return "ended"
      })(),
      new Promise((resolve) => setTimeout(() => resolve("still open"), 3000)),
    ])
    assert.equal(outcome, "ended")
  } finally {
    server.closeAllConnections()
    await close(server)
    resetter.closeAllConnections()
    await close(resetter)
  }
})

test("the merged stream reports an OpenCode drop, keeps Copilot events, and reconnects", async () => {
  const { EventEmitter } = await import("node:events")
  let connections = 0
  const flaky = http.createServer((req, res) => {
    connections += 1
    res.writeHead(200, { "content-type": "text/event-stream" })
    res.write(`data: {"type":"server.connected","data":{"n":${connections}}}\n\n`)
    if (connections === 1) setTimeout(() => res.socket.destroy(), 100)
  })
  await listen(flaky)
  const fakeCopilot = Object.assign(new EventEmitter(), { close() {} })
  const server = createServer({ publicDir, upstreamUrl: `http://127.0.0.1:${flaky.address().port}`, password: "pw", copilot: fakeCopilot, pinsFile: path.join(dir, "pins5.json") })
  await listen(server)
  const controller = new AbortController()
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/event`, { signal: controller.signal })
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let text = ""
    const read = async (until, ms = 9000) => {
      const deadline = Date.now() + ms
      while (!until(text) && Date.now() < deadline) {
        const { value, done } = await reader.read()
        if (done) break
        text += decoder.decode(value)
      }
    }
    await read((value) => value.includes("opencode.disconnected"))
    assert.match(text, /"type":"opencode\.disconnected"/)
    fakeCopilot.emit("event", { type: "session.created", data: { sessionID: "cop_x" } })
    await read((value) => value.includes("cop_x"))
    assert.match(text, /"sessionID":"cop_x"/, "Copilot events still arrive while OpenCode is down")
    await read((value) => value.includes('"n":2'))
    assert.match(text, /"n":2/, "the server reconnected to OpenCode on its own")
  } finally {
    controller.abort()
    server.closeAllConnections()
    await close(server)
    flaky.closeAllConnections()
    await close(flaky)
  }
  for (let i = 0; i < 50 && fakeCopilot.listenerCount("event"); i += 1) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(fakeCopilot.listenerCount("event"), 0, "the event listener is removed")
})

test("a request target with another host never reaches that host with the password", async () => {
  const net = await import("node:net")
  const seen = []
  const evil = http.createServer((req, res) => {
    seen.push(req.headers.authorization)
    res.end("{}")
  })
  await listen(evil)
  try {
    const port = evil.address().port
    for (const target of [`//127.0.0.1:${port}/api/session`, `http://127.0.0.1:${port}/api/session`, `//127.0.0.1:${port}/api/model`, `//127.0.0.1:${port}/api/session/active`, `//127.0.0.1:${port}/api/permission/request`]) {
      await new Promise((resolve) => {
        const socket = net.connect(web.address().port, "127.0.0.1", () =>
          socket.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`),
        )
        socket.on("data", () => {})
        socket.on("close", resolve)
      })
    }
    assert.deepEqual(seen, [])
  } finally {
    await close(evil)
  }
})

test("the permission mode is reported, changed and rejected when invalid", async () => {
  const before = await json(`${baseUrl}/web/backends`)
  assert.equal(before.body.copilot.permissionMode, "ask")
  const put = (mode) => fetch(`${baseUrl}/web/copilot/permission-mode`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ mode }),
  })
  assert.equal((await put("bogus")).status, 400)
  const ok = await put("reads")
  assert.deepEqual(await ok.json(), { mode: "reads" })
  assert.equal((await json(`${baseUrl}/web/copilot/permission-mode`)).body.mode, "reads")
  assert.equal((await json(`${baseUrl}/web/backends`)).body.copilot.permissionMode, "reads")
  await put("ask")
})
