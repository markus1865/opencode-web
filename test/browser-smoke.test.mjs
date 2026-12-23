import test from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { createServer } from "../opencodeweb-server.mjs"

const publicDir = fileURLToPath(new URL("../public", import.meta.url))
const tempRoot = fs.existsSync("/tmp/opencode") ? "/tmp/opencode" : os.tmpdir()

const SESSION_ID = "ses_browser_smoke"
const SESSION_TITLE = "Browser smoke session"
const PROMPT_TEXT = "Check the browser path."
const PIXEL_IMAGE = `data:image/svg+xml;base64,${Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#222"/></svg>',
).toString("base64")}`

function mockMessages() {
  const messages = []
  for (let index = 0; index < 30; index += 1) {
    const created = 1000 + index * 10
    messages.push({
      id: `msg_user_${index}`,
      type: "user",
      text: `prompt ${index}`,
      time: { created },
    })
    const image = index === 29 ? `\n\n![pixel](${PIXEL_IMAGE})` : ""
    messages.push({
      id: `msg_assistant_${index}`,
      type: "assistant",
      agent: "build",
      model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" },
      content: [{ type: "text", text: `reply ${index}${image}` }],
      time: { created: created + 1, firstToken: created + 2, streamed: created + 8, completed: created + 9 },
      tokens: { output: 1, reasoning: 0 },
    })
  }
  return messages.reverse()
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function sendJson(res, status, body) {
  const data = JSON.stringify(body)
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(data),
    "cache-control": "no-cache",
  })
  res.end(data)
}

function createMockUpstream() {
  const streams = new Set()
  const prompts = []
  const session = {
    id: SESSION_ID,
    title: SESSION_TITLE,
    location: { directory: tempRoot },
    time: { created: 1, updated: 1 },
  }
  const extraSessions = [
    {
      id: "ses_browser_alpha",
      title: "Alpha search target",
      location: { directory: tempRoot },
      time: { created: 3, updated: 3 },
    },
    {
      id: "ses_browser_beta",
      title: "Beta search target",
      location: { directory: tempRoot },
      time: { created: 2, updated: 2 },
    },
    {
      id: "ses_browser_archived",
      title: "Archived search target",
      location: { directory: tempRoot },
      time: { created: 4, updated: 4, archived: 5 },
    },
  ]
  const sessions = [session, ...extraSessions]
  const emptyRoutes = new Set([
    "/api/model",
    "/api/experimental/usage/limits",
    "/api/skill",
    "/api/agent",
    "/api/command",
    "/api/permission/request",
    "/api/form",
    "/api/project",
    "/api/vcs",
    "/api/worktree",
    "/api/mcp",
  ])

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1")
    let body = ""
    req.on("data", (chunk) => {
      body += chunk
    })
    req.on("end", () => {
      if (req.method === "GET" && url.pathname === "/api/event") {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        })
        res.write(": connected\n\n")
        streams.add(res)
        req.on("close", () => streams.delete(res))
        return
      }

      if (req.method === "GET" && url.pathname === "/api/info") {
        return sendJson(res, 200, { version: "0.0.0-test" })
      }
      if (req.method === "GET" && url.pathname === "/api/session/active") {
        return sendJson(res, 200, { data: {} })
      }
      if (req.method === "GET" && url.pathname === "/api/session") {
        const query = (url.searchParams.get("search") || "").toLowerCase()
        const archived = url.searchParams.get("archived")
        const data = sessions.filter(
          (item) =>
            (!query ||
              item.title.toLowerCase().includes(query) ||
              item.location.directory.toLowerCase().includes(query)) &&
            (archived === null ||
              (archived === "true") === (item.time.archived != null)),
        )
        return sendJson(res, 200, { data })
      }
      if (emptyRoutes.has(url.pathname)) {
        return sendJson(res, 200, { data: [] })
      }

      const promptMatch = url.pathname.match(/^\/api\/session\/([^/]+)\/prompt$/)
      if (promptMatch && req.method === "POST") {
        prompts.push({ url: req.url, body })
        return sendJson(res, 200, { data: {} })
      }
      if (req.method === "GET" && url.pathname === `/api/session/${SESSION_ID}`) {
        return sendJson(res, 200, { data: session })
      }
      if (req.method === "GET" && url.pathname === `/api/session/${SESSION_ID}/message`) {
        return sendJson(res, 200, { data: mockMessages() })
      }
      if (url.pathname.startsWith(`/api/session/${SESSION_ID}/`)) {
        return sendJson(res, 200, { data: [] })
      }
      if (url.pathname.startsWith("/api/")) {
        return sendJson(res, 200, { data: [] })
      }
      return sendJson(res, 404, { error: "not found" })
    })
  })

  return {
    server,
    prompts,
    close() {
      for (const stream of streams) stream.end()
      streams.clear()
      return closeServer(server)
    },
  }
}

function listen(server) {
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error)
    server.once("error", onError)
    server.listen(0, "127.0.0.1", () => {
      server.off("error", onError)
      resolve(server.address().port)
    })
  })
}

function closeServer(server) {
  if (!server || !server.listening) return Promise.resolve()
  return new Promise((resolve) => {
    server.close(resolve)
    server.closeAllConnections?.()
  })
}

function findChrome() {
  const names = [
    process.env.CHROME_BIN,
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
    "/snap/bin/chromium",
  ].filter(Boolean)
  for (const name of names) {
    if (name.includes(path.sep)) {
      if (fs.existsSync(name)) return name
      continue
    }
    for (const dir of (process.env.PATH || "").split(path.delimiter)) {
      if (!dir) continue
      const file = path.join(dir, name)
      try {
        fs.accessSync(file, fs.constants.X_OK)
        return file
      } catch {
        // Try the next PATH entry.
      }
    }
  }
  return null
}

function launchBrowser(chrome, userDataDir) {
  const child = spawn(
    chrome,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--mute-audio",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  )

  return new Promise((resolve, reject) => {
    let log = ""
    let done = false
    let timer
    const finish = (error, port) => {
      if (done) return
      done = true
      clearTimeout(timer)
      child.stderr.off("data", onData)
      child.off("exit", onExit)
      if (error) {
        reject(error)
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
        return
      }
      child.stderr.resume()
      resolve({ child, port })
    }
    const onData = (chunk) => {
      log += chunk
      const match = log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)
      if (match) finish(null, Number(match[1]))
    }
    const onExit = () => finish(new Error(`Chromium exited before the debug port opened\n${log.slice(-400)}`))
    child.stderr.on("data", onData)
    child.on("exit", onExit)
    timer = setTimeout(() => finish(new Error(`Chromium did not open the debug port\n${log.slice(-400)}`)), 20_000)
  })
}

function connect(webSocketUrl) {
  const socket = new WebSocket(webSocketUrl)
  const pending = new Map()
  const events = []
  let nextID = 0

  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data)
    if (!message.id) {
      events.push(message)
      return
    }
    const callback = pending.get(message.id)
    if (!callback) return
    pending.delete(message.id)
    callback(message)
  })

  return new Promise((resolve, reject) => {
    socket.addEventListener("error", () => reject(new Error("CDP socket failed")), { once: true })
    socket.addEventListener(
      "open",
      () => {
        resolve({
          send: (method, params = {}) =>
            new Promise((done, fail) => {
              const id = ++nextID
              pending.set(id, (message) =>
                message.error ? fail(new Error(JSON.stringify(message.error))) : done(message.result),
              )
              socket.send(JSON.stringify({ id, method, params }))
            }),
          close: () => socket.close(),
          events,
        })
      },
      { once: true },
    )
  })
}

async function waitFor(check, label, timeout = 20_000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (await check()) return
    await sleep(100)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

async function stopBrowser(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  await new Promise((resolve) => {
    let forceTimer
    let finalTimer
    const finish = () => {
      clearTimeout(forceTimer)
      clearTimeout(finalTimer)
      child.off("exit", finish)
      resolve()
    }
    child.once("exit", finish)
    child.kill("SIGTERM")
    forceTimer = setTimeout(() => {
      child.kill("SIGKILL")
      finalTimer = setTimeout(finish, 1_000)
    }, 5_000)
  })
  await sleep(250)
}

const chrome = findChrome()
const skipReason = chrome
  ? false
  : "Chromium is not installed; set CHROME_BIN to run the browser smoke test"

test("the browser sends a prompt to the upstream", { timeout: 90_000, skip: skipReason }, async () => {
  const userDataDir = fs.mkdtempSync(path.join(tempRoot, "opencode-browser-"))
  const mock = createMockUpstream()
  let web
  let child
  let cdp

  try {
    const mockPort = await listen(mock.server)
    web = createServer({
      publicDir,
      upstreamUrl: `http://127.0.0.1:${mockPort}`,
      password: null,
      pickDirectory: async () => null,
      pinsFile: path.join(userDataDir, "pins.json"),
    })
    const webPort = await listen(web)

    const launched = await launchBrowser(chrome, userDataDir)
    child = launched.child
    const target = await (
      await fetch(`http://127.0.0.1:${launched.port}/json/new?about:blank`, { method: "PUT" })
    ).json()
    cdp = await connect(target.webSocketDebuggerUrl)
    const send = cdp.send
    const evaluate = async (expression) => {
      const result = await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      })
      if (result.exceptionDetails) {
        throw new Error(
          `${result.exceptionDetails.text} ${result.exceptionDetails.exception?.description || ""}`.trim(),
        )
      }
      return result.result.value
    }
    const pressKey = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
      await send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode, modifiers })
      await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode, modifiers })
    }

    await send("Page.enable")
    await send("Runtime.enable")
    await send("Emulation.setDeviceMetricsOverride", {
      width: 1200,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    })
    await send("Page.navigate", { url: `http://127.0.0.1:${webPort}/` })

    await waitFor(
      () =>
        evaluate(
          `Boolean(document.querySelector("#session-list")?.textContent.includes(${JSON.stringify(SESSION_TITLE)}))`,
        ),
      "the session title",
    )

    await evaluate(`(() => {
      const row = document.querySelector('[data-session="${SESSION_ID}"]')
      row?.click()
      return Boolean(row)
    })()`)
    await waitFor(
      () => evaluate(`Boolean(document.querySelector('[data-session="${SESSION_ID}"].current'))`),
      "the selected session",
    )
    await waitFor(() => evaluate(`Boolean(document.querySelector(".md img"))`), "the markdown image")

    const reuse = await evaluate(`(() => {
      const timeline = document.querySelector("#timeline")
      const image = [...document.querySelectorAll(".md img")].at(-1)
      if (!image) return { error: "no image" }
      window.smokeImage = image
      const before = timeline.scrollTop
      timeline.scrollTop = Math.max(0, before - 140)
      return { before, after: timeline.scrollTop, src: image.getAttribute("src") }
    })()`)
    assert.equal(reuse.error, undefined)
    assert.match(reuse.src, /^data:image\/svg\+xml;base64,/)
    assert.ok(reuse.after < reuse.before)
    await sleep(400)
    const kept = await evaluate(`(() => ({
      connected: Boolean(window.smokeImage?.isConnected),
      same: window.smokeImage === [...document.querySelectorAll(".md img")].at(-1),
    }))()`)
    assert.deepEqual(kept, { connected: true, same: true })

    await evaluate(`(() => {
      const input = document.querySelector("#input")
      input.value = ${JSON.stringify(PROMPT_TEXT)}
      input.dispatchEvent(new Event("input", { bubbles: true }))
      document.querySelector("#send").click()
      return true
    })()`)

    await waitFor(() => mock.prompts.length > 0, "the prompt request")
    const received = mock.prompts[0]
    assert.match(received.url, new RegExp(`/api/session/${SESSION_ID}/prompt$`))
    assert.equal(JSON.parse(received.body).text, PROMPT_TEXT)

    await evaluate(`(() => {
      document.querySelector('[data-session="${SESSION_ID}"]').click()
      return true
    })()`)
    assert.equal(await evaluate(`document.activeElement?.id || ""`), "input")

    await evaluate(`(() => {
      const timeline = document.querySelector("#timeline")
      timeline.scrollTop = Math.max(0, timeline.scrollTop - 200)
      return true
    })()`)
    await sleep(400)
    await evaluate(`(() => {
      const timeline = document.querySelector("#timeline")
      timeline.scrollTop = timeline.scrollHeight
      return true
    })()`)
    await sleep(400)
    const currentDot = () =>
      evaluate(
        `[...document.querySelectorAll(".jump-dot")].findIndex((dot) => dot.classList.contains("current"))`,
      )
    await pressKey("ArrowUp", "ArrowUp", 38, 1)
    assert.equal(await evaluate(`document.activeElement?.id || ""`), "timeline")
    assert.ok(
      await evaluate(
        `document.querySelector("#timeline").scrollHeight - document.querySelector("#timeline").scrollTop - document.querySelector("#timeline").clientHeight <= 1`,
      ),
      "the first Alt+Up does not move the scroll position",
    )
    await pressKey("ArrowUp", "ArrowUp", 38, 1)
    await pressKey("ArrowUp", "ArrowUp", 38, 1)
    assert.equal(await currentDot(), 28, "Alt+Up moves to older prompts after the focus press")
    await pressKey("ArrowDown", "ArrowDown", 40, 1)
    assert.equal(await currentDot(), 29, "Alt+Down moves to the newest prompt")
    await pressKey("ArrowDown", "ArrowDown", 40, 1)
    assert.equal(
      await evaluate(`document.activeElement?.id || ""`),
      "input",
      "Alt+Down at the end of the chat focuses the prompt",
    )

    await pressKey("l", "KeyL", 76, 1)
    assert.equal(await evaluate(`document.activeElement?.dataset?.session || ""`), SESSION_ID)
    await pressKey("ArrowUp", "ArrowUp", 38)
    assert.notEqual(await evaluate(`document.activeElement?.dataset?.session || ""`), SESSION_ID)
    await pressKey("ArrowDown", "ArrowDown", 40)
    assert.equal(await evaluate(`document.activeElement?.dataset?.session || ""`), SESSION_ID)

    await evaluate(`document.querySelector('[data-pin="ses_browser_beta"]')?.click()`)
    await waitFor(
      () =>
        evaluate(
          `document.querySelector("#session-list [data-session]")?.dataset.session === "ses_browser_beta"`,
        ),
      "the pinned session at the top",
    )
    assert.equal(
      await evaluate(`document.querySelector("#session-list .pinned-label")?.textContent || ""`),
      "pinned",
    )
    assert.equal(
      await evaluate(
        `document.querySelector('[data-pin="ses_browser_beta"]')?.getAttribute("aria-pressed")`,
      ),
      "true",
    )
    await evaluate(`document.querySelector('[data-pin="ses_browser_beta"]')?.click()`)
    await waitFor(
      () =>
        evaluate(
          `document.querySelector('[data-pin="ses_browser_beta"]')?.getAttribute("aria-pressed") === "false"`,
        ),
      "the unpinned session",
    )

    await evaluate(`(() => {
      const search = document.querySelector("#session-search")
      search.focus()
      search.value = "alpha"
      search.dispatchEvent(new Event("input", { bubbles: true }))
      return true
    })()`)
    await waitFor(
      () =>
        evaluate(
          `[...document.querySelectorAll("#session-list [data-session]")].map((row) => row.dataset.session).join(",") === "ses_browser_alpha"`,
        ),
      "the filtered search result",
    )
    await pressKey("ArrowDown", "ArrowDown", 40)
    assert.equal(await evaluate(`document.activeElement?.dataset?.session || ""`), "ses_browser_alpha")
    await sleep(600)
    assert.equal(await evaluate(`document.activeElement?.dataset?.session || ""`), "ses_browser_alpha")
    await pressKey("ArrowUp", "ArrowUp", 38)
    assert.equal(await evaluate(`document.activeElement?.id || ""`), "session-search")
    await pressKey("Escape", "Escape", 27)
    assert.equal(await evaluate(`document.querySelector("#session-search").value`), "")

    await evaluate(`(() => {
      const search = document.querySelector("#session-search")
      search.focus()
      search.value = "archived"
      search.dispatchEvent(new Event("input", { bubbles: true }))
      return true
    })()`)
    await waitFor(
      () =>
        evaluate(
          `[...document.querySelectorAll("#session-list [data-session]")].map((row) => row.dataset.session).join(",") === "ses_browser_archived"`,
        ),
      "the archived search result",
    )
    assert.equal(
      await evaluate(
        `Boolean(document.querySelector('#session-list .session-wrap.archived [data-restore="ses_browser_archived"]'))`,
      ),
      true,
    )
    assert.equal(
      await evaluate(`document.querySelector("#session-list .s-archived")?.textContent || ""`),
      "archived",
    )
    await pressKey("ArrowDown", "ArrowDown", 40)
    assert.equal(
      await evaluate(`document.activeElement?.dataset?.session || ""`),
      "ses_browser_archived",
    )
    await pressKey("Escape", "Escape", 27)

    await evaluate(`(() => {
      const input = document.querySelector("#input")
      input.value = "/models"
      input.dispatchEvent(new Event("input", { bubbles: true }))
      document.querySelector("#send").click()
      return true
    })()`)
    await waitFor(
      () => evaluate(`document.querySelector("#model-menu").hidden === false`),
      "the model picker after the /models click",
    )
    await pressKey("Escape", "Escape", 27)
    assert.equal(await evaluate(`document.querySelector("#model-menu").hidden`), true)
    assert.equal(await evaluate(`document.activeElement?.id || ""`), "input")
    await pressKey("a", "KeyA", 65, 1)
    assert.equal(await evaluate(`document.querySelector("#agent-menu").hidden`), false)
    await pressKey("Escape", "Escape", 27)
    assert.equal(await evaluate(`document.querySelector("#agent-menu").hidden`), true)
    assert.equal(await evaluate(`document.activeElement?.id || ""`), "input")

    await evaluate(`(() => {
      const search = document.querySelector("#session-search")
      search.value = ""
      search.dispatchEvent(new Event("input", { bubbles: true }))
      return true
    })()`)
    await waitFor(
      () => evaluate(`Boolean(document.querySelector('[data-more="${SESSION_ID}"]'))`),
      "the session actions button",
    )
    await evaluate(`(() => {
      document.querySelector('[data-more="${SESSION_ID}"]')?.click()
      return true
    })()`)
    await waitFor(
      () => evaluate(`document.querySelector("#session-menu").hidden === false`),
      "the session menu",
    )
    await evaluate(`document.querySelector('#session-menu [data-action="delete"]')?.click()`)
    await waitFor(
      () => evaluate(`document.querySelector("#session-dialog").hidden === false`),
      "the delete dialog",
    )
    assert.equal(await evaluate(`document.activeElement?.id || ""`), "dialog-cancel")
    await pressKey("ArrowRight", "ArrowRight", 39)
    assert.equal(await evaluate(`document.activeElement?.id || ""`), "dialog-confirm")
    await pressKey("ArrowDown", "ArrowDown", 40)
    assert.equal(await evaluate(`document.activeElement?.id || ""`), "dialog-cancel")
    await pressKey("ArrowLeft", "ArrowLeft", 37)
    assert.equal(await evaluate(`document.activeElement?.id || ""`), "dialog-confirm")
    await pressKey("ArrowUp", "ArrowUp", 38)
    assert.equal(await evaluate(`document.activeElement?.id || ""`), "dialog-cancel")
    await pressKey("Escape", "Escape", 27)
    assert.equal(await evaluate(`document.querySelector("#session-dialog").hidden`), true)

    await evaluate(`(() => {
      const click = (sessionID, options) => {
        document
          .querySelector('[data-session="' + sessionID + '"]')
          ?.dispatchEvent(new MouseEvent("click", { bubbles: true, ...options }))
      }
      click("ses_browser_alpha", { ctrlKey: true })
      click("ses_browser_beta", { ctrlKey: true })
      return true
    })()`)
    assert.equal(await evaluate(`document.querySelector("#session-selection").hidden`), false)
    assert.equal(await evaluate(`document.querySelector("#selection-count").textContent`), "2 selected")
    assert.equal(
      await evaluate(
        `document.querySelectorAll("#session-list .session-wrap.selected").length`,
      ),
      2,
    )

    await evaluate(`(() => {
      document
        .querySelector('[data-session="ses_browser_smoke"]')
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }))
      return true
    })()`)
    assert.equal(
      await evaluate(
        `[...document.querySelectorAll("#session-list .session-wrap.selected")].map((wrap) => wrap.querySelector("[data-session]").dataset.session).join(",")`,
      ),
      "ses_browser_beta,ses_browser_smoke",
    )

    await evaluate(`document.querySelector("#selection-delete")?.click()`)
    await waitFor(
      () => evaluate(`document.querySelector("#session-dialog").hidden === false`),
      "the selected-session delete dialog",
    )
    assert.equal(await evaluate(`document.querySelector("#dialog-title").textContent`), "delete sessions")
    assert.match(
      await evaluate(`document.querySelector("#dialog-text").textContent`),
      /Delete 2 selected sessions/,
    )
    await pressKey("Escape", "Escape", 27)
    assert.equal(await evaluate(`document.querySelector("#session-dialog").hidden`), true)

    await evaluate(`document.querySelector("#selection-clear")?.click()`)
    assert.equal(await evaluate(`document.querySelector("#session-selection").hidden`), true)

    await sleep(300)
    const exceptions = cdp.events
      .filter((event) => event.method === "Runtime.exceptionThrown")
      .map(
        (event) =>
          event.params.exceptionDetails.exception?.description || event.params.exceptionDetails.text,
      )
    const consoleErrors = cdp.events
      .filter(
        (event) =>
          event.method === "Runtime.consoleAPICalled" && ["error", "assert"].includes(event.params.type),
      )
      .map((event) => event.params.args.map((argument) => argument.value || argument.description).join(" "))
      .filter((message) => !/favicon/i.test(message))
    assert.deepEqual(exceptions, [])
    assert.deepEqual(consoleErrors, [])
  } finally {
    cdp?.close()
    await stopBrowser(child)
    await closeServer(web)
    await mock.close()
    fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
