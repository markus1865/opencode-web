import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import vm from "node:vm"
import { createServer } from "../opencodeweb-server.mjs"

const source = fs.readFileSync(new URL("../public/js/parts/12-store.js", import.meta.url), "utf8")

function client(base, storage = new Map()) {
  const state = { pins: new Set(), sessions: [], archivedSessions: [] }
  const node = { addEventListener() {} }
  const context = vm.createContext({
    state,
    config: { recentDirectories: 12, historyLimit: 50, maxClosedTabs: 20, maxTabs: 1 },
    $: () => node,
    window: { addEventListener() {} },
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    async api(url, options = {}) {
      const response = await fetch(base + url, {
        ...options,
        headers: options.body ? { "content-type": "application/json" } : {},
      })
      if (!response.ok) throw new Error(String(response.status))
      return response.json()
    },
    toast() {},
    renderSessions() {},
  })
  vm.runInContext(source, context)
  return { context, state, storage, run: (code) => vm.runInContext(code, context) }
}

async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  return `http://127.0.0.1:${server.address().port}`
}

test("pins migrate, synchronize after refresh, and survive a server restart", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-web-pins-"))
  const pinsFile = path.join(dir, "state", "pins.json")
  let server = createServer({ pinsFile })
  try {
    let base = await listen(server)
    const first = client(base, new Map([["ocweb.pins", '["legacy-a"]']]))
    const second = client(base, new Map([["ocweb.pins", '["legacy-b"]']]))
    await first.run("loadPins()")
    await second.run("loadPins()")
    assert.deepEqual([...second.state.pins], ["legacy-a", "legacy-b"])
    await first.run("loadPins()")
    assert.deepEqual([...first.state.pins], ["legacy-a", "legacy-b"])

    first.run('togglePin("legacy-a")')
    first.run('togglePin("new")')
    await first.run("pinsWrite")
    second.run('togglePin("other")')
    await second.run("pinsWrite")
    await second.run("loadPins()")
    assert.deepEqual([...second.state.pins], ["legacy-b", "new", "other"])

    await new Promise((resolve) => server.close(resolve))
    server = createServer({ pinsFile })
    base = await listen(server)
    const fresh = client(base)
    await fresh.run("loadPins()")
    assert.deepEqual([...fresh.state.pins], ["legacy-b", "new", "other"])
  } finally {
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("shared pin endpoint rejects cross-origin and invalid writes", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-web-pins-"))
  const server = createServer({ pinsFile: path.join(dir, "pins.json") })
  try {
    const base = await listen(server)
    const post = (body, headers = {}) => fetch(`${base}/web/pins`, { method: "POST", body, headers })
    assert.equal((await post('{"add":["a"],"remove":[]}', {
      origin: "http://evil.example", "content-type": "application/json",
    })).status, 403)
    assert.equal((await post('{"add":["a"],"remove":[]}')).status, 415)
    assert.equal((await post('{"add":[7],"remove":[]}', { "content-type": "application/json" })).status, 400)
    assert.deepEqual(await (await fetch(`${base}/web/pins`)).json(), { pins: [] })
  } finally {
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
