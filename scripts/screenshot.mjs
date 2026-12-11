import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { createDemo } from "./demo.mjs"
import { composeApp, composeIndex } from "../compose.mjs"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const publicDir = path.join(root, "public")
const output = path.join(root, "docs", "screenshot.png")
const settingsOutput = path.join(root, "docs", "settings.png")
const connectOutput = path.join(root, "docs", "connect.png")
const lightOutput = path.join(root, "docs", "light.png")
const mentionsOutput = path.join(root, "docs", "mentions.png")
const demo = createDemo()

// Fictional services for the connect panel screenshot.
const demoIntegrations = [
  {
    id: "northwind",
    name: "Northwind AI",
    methods: [{ type: "key" }, { type: "env", names: ["NORTHWIND_API_KEY"] }],
    connections: [{ type: "credential", id: "cred_northwind", label: "Personal", method: "key" }],
  },
  {
    id: "contoso",
    name: "Contoso Cloud",
    methods: [{ id: "browser", type: "oauth", label: "Login with Contoso" }],
    connections: [],
  },
  {
    id: "fabrikam",
    name: "Fabrikam",
    methods: [{ type: "key" }, { type: "env", names: ["FABRIKAM_API_KEY"] }],
    connections: [],
  },
  {
    id: "tailspin",
    name: "Tailspin Labs",
    methods: [{ id: "tailspin-login", type: "command", label: "Tailspin login" }],
    connections: [],
  },
  {
    id: "adventure-works",
    name: "Adventure Works",
    methods: [{ type: "key" }],
    connections: [
      {
        type: "credential",
        id: "cred_adventure",
        label: "Work",
        method: "key",
        status: { status: "needs_auth" },
      },
    ],
  },
]
// Show both backend labels in the published screenshots.
const copilotSessions = new Map([
  ["ses_demo_flaky", "cop_flaky"],
  ["ses_demo_pnpm", "cop_pnpm"],
])
for (const session of demo.sessions) {
  const id = copilotSessions.get(session.id)
  if (id) session.id = id
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function sendJson(res, body, status = 200) {
  const data = JSON.stringify(body)
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(data),
    "cache-control": "no-cache",
  })
  res.end(data)
}

function sendText(res, body, type) {
  res.writeHead(200, {
    "content-type": type,
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-cache",
  })
  res.end(body)
}

function sendFile(res, file) {
  fs.readFile(file, (error, data) => {
    if (error) {
      res.writeHead(404, { "content-type": "text/plain" })
      res.end("not found")
      return
    }
    res.writeHead(200, {
      "content-type": MIME[path.extname(file)] || "application/octet-stream",
      "cache-control": "no-cache",
    })
    res.end(data)
  })
}

function startServer() {
  const streams = new Set()
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost")
    const pathname = decodeURIComponent(url.pathname)

    if (pathname === "/api/event") {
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

    if (pathname === "/web/backends") {
      return sendJson(res, {
        opencode: { available: true },
        copilot: { available: true, connected: true },
      })
    }

    if (pathname === "/web/pins") {
      req.resume()
      return sendJson(res, { pins: [] })
    }

    if (pathname.startsWith("/api/")) {
      if (pathname === "/api/info") return sendJson(res, { version: "2.4.3" })
      if (pathname === "/api/session/active") return sendJson(res, { data: {} })
      if (pathname === "/api/model") return sendJson(res, { data: [demo.model] })
      if (pathname === "/api/experimental/usage/limits") return sendJson(res, { data: demo.limits })
      if (pathname === "/api/session") {
        const archived = url.searchParams.get("archived")
        const search = (url.searchParams.get("search") || "").toLowerCase()
        return sendJson(res, {
          data: demo.sessions.filter(
            (session) =>
              (archived === null ||
                (archived === "true") === (session.time?.archived != null)) &&
              (!search || session.title.toLowerCase().includes(search)),
          ),
        })
      }
      if (pathname === "/api/skill") return sendJson(res, { data: demo.skills })
      if (pathname === "/api/fs/find") {
        const query = (url.searchParams.get("query") || "").toLowerCase()
        return sendJson(res, {
          data: demo.files.filter((file) => file.path.toLowerCase().includes(query)),
        })
      }
      if (pathname === "/api/fs/list") return sendJson(res, { data: demo.files })
      if (pathname === "/api/command") return sendJson(res, { data: [] })
      if (pathname === "/api/permission/request" || pathname === "/api/form") {
        return sendJson(res, { data: [] })
      }
      if (pathname === "/api/agent") {
        return sendJson(res, {
          data: [{ id: "build", name: "Build", mode: "primary", description: "Build and edit code" }],
        })
      }
      if (pathname === "/api/project") {
        return sendJson(res, [
          {
            id: "prj_demo",
            canonical: "/home/dev/projects",
            name: "Roastery",
            time: { created: 1, updated: 1, active: 1 },
            sandboxes: [],
          },
        ])
      }
      if (pathname === "/api/vcs") {
        return sendJson(res, {
          location: { directory: demo.sessions[0].location.directory },
          data: { provider: "git", branch: { current: "main", default: "main" } },
        })
      }
      if (pathname === "/api/vcs/base") {
        return sendJson(res, {
          location: { directory: demo.sessions[0].location.directory },
          data: { name: "main", ref: "refs/heads/main", source: "default" },
        })
      }
      if (pathname === "/api/worktree") {
        return sendJson(res, [{ directory: demo.sessions[0].location.directory, strategy: "git" }])
      }
      if (pathname === "/api/mcp") return sendJson(res, { data: [] })
      if (pathname === "/api/integration") return sendJson(res, { data: demoIntegrations })

      const match = pathname.match(/^\/api\/session\/([^/]+)(?:\/(message|permission|form|inbox))?$/)
      if (match) {
        const sessionID = match[1]
        if (!match[2]) {
          const session = demo.sessions.find((item) => item.id === sessionID)
          return session ? sendJson(res, { data: session }) : sendJson(res, { error: "not found" }, 404)
        }
        if (match[2] === "message") {
          const messages = demo.messages[sessionID] || []
          if (url.searchParams.get("type") === "user") {
            return sendJson(res, {
              data: messages.filter((message) => message.type === "user").slice(-1),
              cursor: { previous: null, next: null },
            })
          }
          return sendJson(res, {
            data: messages,
            cursor: { previous: null, next: null },
          })
        }
        return sendJson(res, { data: [] })
      }

      return sendJson(res, { error: "not found" }, 404)
    }

    if (pathname === "/" || pathname === "/index.html") {
      try {
        return sendText(res, composeIndex(publicDir), MIME[".html"])
      } catch (error) {
        res.writeHead(500, { "content-type": "text/plain" })
        res.end(error.message)
        return
      }
    }
    if (pathname === "/app.js") {
      try {
        return sendText(res, composeApp(publicDir), MIME[".js"])
      } catch (error) {
        res.writeHead(500, { "content-type": "text/plain" })
        res.end(error.message)
        return
      }
    }
    const name = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "")
    const file = path.resolve(publicDir, name)
    if (file !== publicDir && !file.startsWith(publicDir + path.sep)) {
      res.writeHead(403, { "content-type": "text/plain" })
      res.end("forbidden")
      return
    }
    sendFile(res, file)
  })

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        port: server.address().port,
        close: () =>
          new Promise((done) => {
            for (const stream of streams) stream.end()
            server.close(done)
          }),
      })
    })
  })
}

function findChrome() {
  const names = [
    process.env.CHROME_BIN,
    "chromium",
    "chromium-browser",
    "google-chrome",
    "google-chrome-stable",
    "/snap/bin/chromium",
  ].filter(Boolean)
  for (const name of names) {
    if (name.includes(path.sep)) {
      if (fs.existsSync(name)) return name
      continue
    }
    for (const dir of (process.env.PATH || "").split(path.delimiter)) {
      const file = path.join(dir, name)
      if (fs.existsSync(file)) return file
    }
  }
  throw new Error("Chromium not found. Set CHROME_BIN to the browser path.")
}

function launchBrowser(chrome, userDataDir) {
  const child = spawn(
    chrome,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--hide-scrollbars",
      "--mute-audio",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-dev-shm-usage",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  )
  return new Promise((resolve, reject) => {
    let log = ""
    let timer
    const finish = (error, port) => {
      clearTimeout(timer)
      child.stderr.off("data", onData)
      child.off("exit", onExit)
      if (error) reject(error)
      else {
        child.stderr.resume()
        resolve({ child, port })
      }
    }
    const onData = (chunk) => {
      log += chunk
      const match = log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)
      if (match) finish(null, Number(match[1]))
    }
    const onExit = () => finish(new Error(`Chromium exited before the debug port opened\n${log.slice(-400)}`))
    child.stderr.on("data", onData)
    child.on("exit", onExit)
    timer = setTimeout(() => finish(new Error(`Chromium did not open the debug port\n${log.slice(-400)}`)), 15_000)
  })
}

function connect(webSocketUrl) {
  const socket = new WebSocket(webSocketUrl)
  const pending = new Map()
  const events = []
  let nextID = 0
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data)
    if (!message.id) {
      events.push(message)
      return
    }
    const callback = pending.get(message.id)
    if (!callback) return
    pending.delete(message.id)
    callback(message)
  }
  return new Promise((resolve, reject) => {
    socket.onerror = () => reject(new Error("CDP socket failed"))
    socket.onopen = () => {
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
    }
  })
}

async function waitFor(check, label, timeout = 20_000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (await check()) return
    await sleep(120)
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

async function main() {
  const server = await startServer()
  let child
  let userDataDir
  let cdp
  try {
    const chrome = findChrome()
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-screenshot-"))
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

    await send("Page.enable")
    await send("Runtime.enable")
    await send("Emulation.setDeviceMetricsOverride", {
      width: 1600,
      height: 1000,
      deviceScaleFactor: 2,
      mobile: false,
    })
    await send("Page.navigate", { url: `http://127.0.0.1:${server.port}/` })
    await waitFor(
      () => evaluate("Boolean(document.querySelector('.msg.assistant') && document.querySelector('#conn.on'))"),
      "the timeline",
    )
    await waitFor(() => evaluate("document.querySelector('figure.img img')?.complete"), "the chart")
    await waitFor(
      () => evaluate("document.querySelectorAll('.tab').length === 1"),
      "one tab",
    )
    await evaluate(`(async () => {
      const data = new DataTransfer()
      data.items.add(new File(["date,orders 2026-11-25 168"], "orders.csv", { type: "text/plain" }))
      document.querySelector("#composer").dispatchEvent(
        new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }),
      )
      await new Promise((resolve) => setTimeout(resolve, 600))
      return true
    })()`)
    await waitFor(() => evaluate("Boolean(document.querySelector('#attachments .attachment.file'))"), "the file card")
    await evaluate(`(() => {
      const input = document.querySelector("#input")
      input.value = "Add a tooltip with the exact count."
      input.dispatchEvent(new Event("input", { bubbles: true }))
      return true
    })()`)
    const point = await evaluate(`(() => {
      const button = document.querySelector("[data-edit]")
      if (!button) return null
      const rect = button.getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    })()`)
    if (point) {
      await send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: point.x,
        y: point.y,
        button: "none",
        buttons: 0,
      })
    }
    await sleep(500)
    const browserErrors = [
      ...cdp.events
        .filter((event) => event.method === "Runtime.exceptionThrown")
        .map((event) => event.params.exceptionDetails.text),
      ...cdp.events
        .filter(
          (event) =>
            event.method === "Runtime.consoleAPICalled" && ["error", "assert"].includes(event.params.type),
        )
        .map((event) => event.params.args.map((arg) => arg.value || arg.description).join(" ")),
    ]
    if (browserErrors.length) throw new Error(`Browser errors:\n${browserErrors.join("\n")}`)
    const capture = async (file) => {
      const shot = await send("Page.captureScreenshot", { format: "png" })
      const png = Buffer.from(shot.data, "base64")
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, png)
      console.log(`Wrote ${path.relative(root, file)} (${png.readUInt32BE(16)}x${png.readUInt32BE(20)})`)
    }
    await capture(output)
    await evaluate("document.querySelector('#settings-btn')?.click()")
    await sleep(400)
    await capture(settingsOutput)
    await evaluate("document.querySelector('#settings-cancel')?.click()")
    await evaluate(`(() => {
      const input = document.querySelector("#input")
      input.value = "/connect"
      input.dispatchEvent(new Event("input", { bubbles: true }))
      document.querySelector("#send").click()
      return true
    })()`)
    await waitFor(
      () => evaluate("document.querySelectorAll('#connect-body .connect-row').length >= 3"),
      "the connect panel",
    )
    await sleep(300)
    await capture(connectOutput)
    await send("Page.navigate", { url: `http://127.0.0.1:${server.port}/` })
    await waitFor(
      () => evaluate("Boolean(document.querySelector('.msg.assistant') && document.querySelector('#conn.on'))"),
      "the timeline for the mention screenshot",
    )
    await evaluate(`(() => {
      const input = document.querySelector("#input")
      input.value = "@release-checklist"
      input.setSelectionRange(input.value.length, input.value.length)
      input.dispatchEvent(new Event("input", { bubbles: true }))
      return true
    })()`)
    await waitFor(() => evaluate("Boolean(document.querySelector('#prompt-menu .prompt-item.skill'))"), "the skill mention")
    await evaluate(`document.querySelector("#prompt-menu .prompt-item.skill[data-index='0']")?.click()`)
    await evaluate(`(() => {
      const input = document.querySelector("#input")
      input.value = "@release-checklist Compare the latest release @release"
      input.setSelectionRange(input.value.length, input.value.length)
      input.dispatchEvent(new Event("input", { bubbles: true }))
      return true
    })()`)
    await waitFor(
      () => evaluate("Boolean(document.querySelector('#attachments .skill-chip') && !document.querySelector('#prompt-menu').hidden && document.querySelector('#prompt-menu .prompt-item.skill') && document.querySelector('#prompt-menu .prompt-item.file'))"),
      "the selected skill and matching file suggestions",
    )
    await capture(mentionsOutput)
    await evaluate(`(() => {
      localStorage.setItem("ocweb.settings", JSON.stringify({ theme: "light" }))
      return true
    })()`)
    await send("Page.navigate", { url: `http://127.0.0.1:${server.port}/` })
    await waitFor(
      () => evaluate("Boolean(document.querySelector('.msg.assistant') && document.documentElement.dataset.theme === 'light')"),
      "the light theme",
    )
    await sleep(600)
    await capture(lightOutput)
  } finally {
    cdp?.close()
    await stopBrowser(child)
    await server.close()
    if (userDataDir) fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
