#!/usr/bin/env node
import http from "node:http"
import fs from "node:fs"
import path from "node:path"
import os from "node:os"
import { timingSafeEqual } from "node:crypto"
import { execFile, execFileSync } from "node:child_process"
import { promisify } from "node:util"
import { fileURLToPath, pathToFileURL } from "node:url"
import { composeApp, composeIndex } from "./compose.mjs"
import { COPILOT_PROVIDER, createCopilotBackend, isCopilotId } from "./copilot-backend.mjs"
import { createSourceServer, localRequest, readPrivateCredential } from "./source-viewer.mjs"
import { clearSessionCookieHeader, createSessionCookieHeader, LOGIN_TOKEN_TTL_MINUTES, openWebAccess } from "./web-access.mjs"
import { openSourceRoots } from "./source-roots.mjs"
import { configHome, webSettingsDir, webSettingsFile, webStateFile } from "./settings.mjs"
import { buildDiagnostics, formatDiagnostics, formatVersionLabel } from "./diagnostics.mjs"

const here = path.dirname(fileURLToPath(import.meta.url))
const defaultPublicDir = path.join(here, "public")

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
}

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".svg"])
const PAGE_EXT = new Set([".html", ".htm"])
const defaultPagesDir = path.join(os.homedir(), "public_html")
// Reports run their own scripts but get an opaque origin, so they cannot reach the API.
const PAGE_CSP = "sandbox allow-scripts allow-popups allow-downloads"

const FORWARD_REQUEST = [
  "accept",
  "accept-language",
  "content-type",
  "content-length",
  "range",
  "if-none-match",
  "if-modified-since",
  "last-event-id",
]

const FORWARD_RESPONSE = [
  "content-type",
  "content-length",
  "etag",
  "last-modified",
  "content-disposition",
  "accept-ranges",
  "content-range",
]

const defaultPinsFile = () => webStateFile("pins.json")

function packageVersion(dir) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"))
    return typeof data.version === "string" && data.version ? data.version : "unknown"
  } catch {
    return "unknown"
  }
}

export function webVersionInfo(dir = here) {
  const version = packageVersion(dir)
  let commit = ""
  let dirty = false
  try {
    const options = { cwd: dir, encoding: "utf8", timeout: 2000 }
    commit = execFileSync("git", ["rev-parse", "--short=7", "HEAD"], options).trim()
    dirty = execFileSync("git", ["status", "--porcelain"], options).trim().length > 0
  } catch {
    commit = ""
    dirty = false
  }
  return { version, commit, dirty, label: formatVersionLabel(version, commit, dirty) }
}

let cachedVersionInfo
export function webVersionLabel(dir = here) {
  cachedVersionInfo ||= webVersionInfo(dir)
  return cachedVersionInfo.label
}

export function readPassword() {
  if (process.env.OPENCODE_PASSWORD) return process.env.OPENCODE_PASSWORD
  const file = process.env.OPENCODE_SERVICE_FILE || path.join(configHome(), "opencode", "service.json")
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"))
    return typeof data.password === "string" ? data.password : undefined
  } catch {
    return undefined
  }
}

function send(res, status, body, type = "text/plain; charset=utf-8") {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" })
  res.end(body)
}

function sendJson(res, status, body) {
  send(res, status, JSON.stringify(body), "application/json")
}

const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"])

const runFile = promisify(execFile)

const PICKERS = {
  linux: [
    { command: "zenity", args: ["--file-selection", "--directory", "--title=Select a directory"] },
    { command: "kdialog", args: ["--getexistingdirectory", os.homedir(), "--title", "Select a directory"] },
    { command: "yad", args: ["--file-selection", "--directory", "--title=Select a directory"] },
    { command: "qarma", args: ["--file-selection", "--directory", "--title=Select a directory"] },
  ],
  darwin: [
    { command: "osascript", args: ["-e", 'POSIX path of (choose folder with prompt "Select a directory")'] },
  ],
  win32: [
    {
      command: "powershell.exe",
      args: [
        "-NoProfile",
        "-STA",
        "-Command",
        [
          "Add-Type -AssemblyName System.Windows.Forms",
          "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog",
          "$dialog.Description = 'Select a directory'",
          "if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dialog.SelectedPath }",
        ].join("\n"),
      ],
    },
  ],
}

// A trailing separator from the picker makes recent directories look different.
function cleanPickedPath(raw) {
  const value = raw.trim()
  if (!value) return null
  if (!path.isAbsolute(value)) throw new Error("The directory picker did not return an absolute path")
  const root = path.parse(value).root
  if (value.length <= root.length) return value
  return value.replace(/[\\/]+$/, "") || root
}

async function runFirstAvailablePicker(candidates) {
  for (const candidate of candidates) {
    let result
    try {
      result = await runFile(candidate.command, candidate.args, { encoding: "utf8" })
    } catch (error) {
      if (error.code === "ENOENT") continue
      // A non-zero exit that is not a missing command means the user cancelled.
      return null
    }
    return cleanPickedPath(result.stdout)
  }
  throw new Error("No directory picker found")
}

export function pickNativeDirectory() {
  const candidates = PICKERS[process.platform]
  if (!candidates) throw new Error("No directory picker found")
  return runFirstAvailablePicker(candidates)
}

function isLoopback(req) {
  return LOOPBACK_ADDRESSES.has(req.socket.remoteAddress || "")
}

function localOrigin(host, port) {
  const address = host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "::1" : host
  const name = address.includes(":") ? `[${address}]` : address
  return `http://${name}:${port}`
}

function isRunningWeb(origin) {
  return new Promise((resolve) => {
    const request = http.get(`${origin}/health`, (response) => {
      let body = ""
      response.setEncoding("utf8")
      response.on("data", (chunk) => {
        body += chunk
      })
      response.on("end", () => {
        try {
          resolve(response.statusCode === 200 && JSON.parse(body).ok === true)
        } catch {
          resolve(false)
        }
      })
    })
    request.setTimeout(1000, () => {
      request.destroy()
      resolve(false)
    })
    request.on("error", () => resolve(false))
  })
}

function reportListenError(error, host, port) {
  if (error.code !== "EADDRINUSE") {
    console.error(`opencode web cannot listen on ${host}:${port}: ${error.message}`)
    process.exitCode = 1
    return
  }
  const origin = localOrigin(host, port)
  isRunningWeb(origin).then((running) => {
    if (running) {
      console.log(`opencode web is already running at ${origin}`)
      return
    }
    console.error(`Port ${port} is in use. Set OPENCODE_WEB_PORT to choose another port.`)
    process.exitCode = 1
  })
}

function readPort(value, name = "OPENCODE_WEB_PORT") {
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} must be a port number: ${value}`)
  }
  return port
}

async function handleDirectoryPicker(req, res, pickDirectory) {
  if (!isLoopback(req)) {
    return sendJson(res, 403, { error: "The directory picker is available on loopback only" })
  }
  if (req.headers.origin) {
    let sameOrigin = false
    try {
      sameOrigin = new URL(req.headers.origin).host === req.headers.host
    } catch {
      sameOrigin = false
    }
    if (!sameOrigin) return sendJson(res, 403, { error: "Cross-origin request rejected" })
  }
  if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" })
  try {
    const directory = (await pickDirectory()) ?? null
    sendJson(res, 200, { data: { directory } })
  } catch (error) {
    if (error?.message === "No directory picker found") {
      return sendJson(res, 501, { error: error.message })
    }
    sendJson(res, 500, { error: error?.message || "The directory picker failed" })
  }
}

async function handlePins(req, res, pinsFile) {
  if (req.headers.origin) {
    try {
      if (new URL(req.headers.origin).host !== req.headers.host) throw new Error("origin")
    } catch {
      return sendJson(res, 403, { error: "Cross-origin request rejected" })
    }
  }
  if (req.method !== "GET" && req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" })
  let changes
  if (req.method === "POST") {
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) {
      return sendJson(res, 415, { error: "Expected JSON" })
    }
    let body = ""
    try {
      for await (const chunk of req) {
        body += chunk
        if (body.length > 65536) return sendJson(res, 413, { error: "Request too large" })
      }
    } catch {
      return
    }
    try {
      changes = JSON.parse(body)
    } catch {
      return sendJson(res, 400, { error: "Invalid JSON" })
    }
    if (!changes || ![changes.add, changes.remove].every(
      (list) => Array.isArray(list) && list.every((id) => typeof id === "string" && id.length > 0 && id.length <= 256),
    )) return sendJson(res, 400, { error: "Invalid pin changes" })
  }
  try {
    let pins = []
    try {
      const saved = JSON.parse(fs.readFileSync(pinsFile, "utf8"))
      if (!Array.isArray(saved) || !saved.every((id) => typeof id === "string")) throw new Error("Invalid pin file")
      pins = saved
    } catch (error) {
      if (error.code !== "ENOENT") throw error
    }
    const result = new Set(pins)
    if (changes) {
      for (const id of changes.add) result.add(id)
      for (const id of changes.remove) result.delete(id)
      fs.mkdirSync(path.dirname(pinsFile), { recursive: true, mode: 0o700 })
      const temp = `${pinsFile}.${process.pid}.tmp`
      fs.writeFileSync(temp, JSON.stringify([...result]), { mode: 0o600 })
      fs.renameSync(temp, pinsFile)
    }
    sendJson(res, 200, { pins: [...result] })
  } catch {
    sendJson(res, 500, { error: "Could not access shared pins" })
  }
}

function allowAppHomeFrame(req, res, url, frameAncestor) {
  if (req.method !== "GET" || url.pathname !== "/") return
  res.removeHeader("x-frame-options")
  res.setHeader("content-security-policy", `frame-ancestors ${frameAncestor}`)
}

function serveStatic(req, res, publicDir, frameAncestor) {
  const url = new URL(req.url, "http://localhost")
  let name = decodeURIComponent(url.pathname)
  if (name === "/") name = "/index.html"
  if (name === "/index.html") {
    try {
      const html = composeIndex(publicDir)
      if (frameAncestor) allowAppHomeFrame(req, res, url, frameAncestor)
      return send(res, 200, html, MIME[".html"])
    } catch (error) {
      return send(res, 500, error.message)
    }
  }
  if (name === "/app.js") {
    try {
      return send(res, 200, composeApp(publicDir), MIME[".js"])
    } catch (error) {
      return send(res, 500, error.message)
    }
  }
  const file = path.resolve(path.join(publicDir, name))
  if (file !== publicDir && !file.startsWith(publicDir + path.sep)) {
    return send(res, 403, "forbidden")
  }
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) return send(res, 404, "not found")
    res.writeHead(200, {
      "content-type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
      "cache-control": "no-store",
      "content-length": stat.size,
    })
    fs.createReadStream(file).pipe(res)
  })
}

function pathInside(root, file) {
  const relative = path.relative(root, file)
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

async function serveProtectedPage(res, file, reportRoot, sourceRoots, ext) {
  let handle
  try {
    handle = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    const stat = await handle.stat()
    if (!stat.isFile()) return send(res, 404, "not found")
    if (stat.size > 25 * 1024 * 1024) return send(res, 413, "file too large")
    const actual = await fs.promises.realpath(`/proc/self/fd/${handle.fd}`)
    if (actual !== file || !pathInside(reportRoot, actual) || sourceRoots.some((root) => pathInside(root, actual))) {
      return send(res, 403, "Source files must be opened in the source viewer")
    }
    res.writeHead(200, {
      "content-type": MIME[ext] || "application/octet-stream",
      "cache-control": "no-store",
      "content-length": stat.size,
      "content-security-policy": PAGE_CSP,
    })
    if (stat.size === 0) return res.end()
    const stream = handle.createReadStream({ end: stat.size - 1 })
    handle = null
    stream.on("error", () => res.destroy())
    res.on("close", () => stream.destroy())
    stream.pipe(res)
  } catch (error) {
    if (!res.headersSent) send(res, error.code === "ENOENT" ? 404 : 403, "Could not safely open report")
    else res.destroy()
  } finally {
    if (handle) await handle.close()
  }
}

function serveLocalFile(req, res, pagesDir, sourceRoots) {
  const url = new URL(req.url, "http://localhost")
  const raw = url.searchParams.get("uri") || ""
  if (!raw.startsWith("file:")) return send(res, 400, "only file: uris")
  let rest = raw.slice(5)
  if (rest.startsWith("//")) {
    const after = rest.slice(2)
    const slash = after.indexOf("/")
    const authority = slash === -1 ? after : after.slice(0, slash)
    if (authority && authority !== "localhost") {
      return send(res, 403, "remote file uris are not allowed")
    }
    rest = slash === -1 ? "/" : after.slice(slash)
  }
  let file
  try {
    file = decodeURIComponent(rest)
  } catch {
    return send(res, 400, "bad uri")
  }
  if (!file.startsWith("/")) return send(res, 400, "not absolute")
  const ext = path.extname(file).toLowerCase()
  const page = PAGE_EXT.has(ext)
  if (!page && !IMAGE_EXT.has(ext)) return send(res, 403, "not an image")
  fs.realpath(file, (err, real) => {
    if (err) return send(res, 404, "not found")
    if (page) {
      let root
      try {
        root = fs.realpathSync(pagesDir)
      } catch {
        return send(res, 403, "pages are only served from " + pagesDir)
      }
      if (!real.startsWith(root + path.sep)) return send(res, 403, "pages are only served from " + pagesDir)
      if (sourceRoots.some((sourceRoot) => pathInside(sourceRoot, real))) {
        return send(res, 403, "Source files must be opened in the source viewer")
      }
      if (sourceRoots.length) {
        serveProtectedPage(res, real, root, sourceRoots, ext).catch(() => res.destroy())
        return
      }
    }
    fs.stat(real, (err, stat) => {
      if (err || !stat.isFile()) return send(res, 404, "not found")
      if (stat.size > 25 * 1024 * 1024) return send(res, 413, "file too large")
      const headers = {
        "content-type": MIME[ext] || "application/octet-stream",
        "cache-control": "no-store",
        "content-length": stat.size,
      }
      if (page) headers["content-security-policy"] = PAGE_CSP
      if (ext === ".svg") headers["content-security-policy"] = "sandbox; default-src 'none'; style-src 'unsafe-inline'"
      res.writeHead(200, headers)
      fs.createReadStream(real).pipe(res)
    })
  })
}

function proxy(req, res, upstream, auth, bodyOverride) {
  const target = new URL(req.url, upstream)
  if (target.origin !== upstream.origin) return send(res, 400, "bad target")
  if (req.url.startsWith("/api/event")) {
    req.setTimeout(0)
    res.setTimeout(0)
  }
  const headers = {}
  for (const name of FORWARD_REQUEST) {
    if (req.headers[name]) headers[name] = req.headers[name]
  }
  if (auth) headers.authorization = auth

  const upstreamReq = http.request(target, { method: req.method, headers }, (upstreamRes) => {
    const out = {}
    for (const name of FORWARD_RESPONSE) {
      if (upstreamRes.headers[name]) out[name] = upstreamRes.headers[name]
    }
    out["x-accel-buffering"] = "no"
    out["content-security-policy"] = "sandbox"
    res.writeHead(upstreamRes.statusCode || 502, out)
    // A reset upstream does not end the pipe, so an event stream would stay open without events.
    upstreamRes.on("error", () => res.destroy())
    upstreamRes.on("aborted", () => res.destroy())
    upstreamRes.pipe(res)
  })

  upstreamReq.on("error", (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { "content-type": "text/plain; charset=utf-8" })
    }
    res.end(`upstream error: ${err.message}`)
  })

  res.on("close", () => {
    if (!res.writableEnded) upstreamReq.destroy()
  })

  if (req.method === "GET" || req.method === "HEAD") upstreamReq.end()
  else if (bodyOverride !== undefined) {
    upstreamReq.setHeader("content-length", Buffer.byteLength(bodyOverride))
    upstreamReq.end(bodyOverride)
  } else req.pipe(upstreamReq)
}

const MAX_BODY = 40 * 1024 * 1024

async function readBody(req, maxBytes = MAX_BODY) {
  req.setEncoding("utf8")
  let body = ""
  let bytes = 0
  for await (const chunk of req) {
    bytes += Buffer.byteLength(chunk)
    if (bytes > maxBytes) throw Object.assign(new Error("Request too large"), { status: 413 })
    body += chunk
  }
  return body
}

function sameOrigin(req) {
  if (!req.headers.origin) return true
  try {
    return new URL(req.headers.origin).host === req.headers.host
  } catch {
    return false
  }
}

// Only the path and query come from the request. A request target such as
// "//host/api/session" must not move the request, with the password, to another host.
function upstreamTarget(req, upstream) {
  const url = new URL(req.url, "http://localhost")
  return new URL(url.pathname + url.search, upstream)
}

function upstreamJson(req, upstream, auth) {
  return new Promise((resolve, reject) => {
    const target = upstreamTarget(req, upstream)
    const headers = { accept: "application/json" }
    if (auth) headers.authorization = auth
    const request = http.request(target, { method: "GET", headers }, (response) => {
      let text = ""
      response.setEncoding("utf8")
      response.on("data", (chunk) => {
        text += chunk
      })
      response.on("end", () => {
        try {
          resolve({ status: response.statusCode, json: JSON.parse(text) })
        } catch (error) {
          reject(error)
        }
      })
    })
    request.setTimeout(10_000, () => request.destroy(new Error("upstream timeout")))
    request.on("error", reject)
    request.end()
  })
}

// An OpenCode failure must not hide the Copilot sessions, so a failed fetch gives an empty body.
async function upstreamOrEmpty(req, upstream, auth, empty) {
  try {
    const result = await upstreamJson(req, upstream, auth)
    if (result.status === 200 && result.json && typeof result.json === "object") return result.json
  } catch {
    /* OpenCode is not reachable */
  }
  return empty
}

async function upstreamSessionWindow(req, upstream, auth, limit) {
  const url = new URL(req.url, "http://localhost")
  const sessions = []
  const seen = new Set()
  let body = { data: [] }
  let cursor = null
  let more = false
  do {
    url.searchParams.set("limit", String(Math.min(limit - sessions.length, 1000)))
    if (cursor) url.searchParams.set("cursor", cursor)
    try {
      const response = await upstreamJson({ url: url.pathname + url.search }, upstream, auth)
      if (response.status !== 200 || !response.json || typeof response.json !== "object") throw new Error("Session list unavailable")
      body = response.json
    } catch {
      if (cursor) throw new Error("Cannot continue loading OpenCode sessions")
      return { body, sessions, more: false }
    }
    const page = Array.isArray(body.data) ? body.data : []
    sessions.push(...page)
    const next = body.cursor?.next
    more = Boolean(next)
    if (!next || !page.length) {
      more = false
      break
    }
    if (seen.has(next)) throw new Error("OpenCode session pagination did not advance")
    seen.add(next)
    cursor = next
  } while (sessions.length < limit)
  return { body, sessions, more }
}

const COPILOT_WAIT = 1500
const LATE = Symbol("late")

// Copilot can need a few seconds to start. OpenCode data must not wait for it, so a slow
// answer is replaced by the fallback and an event tells the browser to ask again.
async function withinCopilotWait(promise, fallback, onLate) {
  let timer
  const slow = new Promise((resolve) => {
    timer = setTimeout(() => resolve(LATE), COPILOT_WAIT)
  })
  const value = await Promise.race([promise.catch(() => fallback), slow])
  clearTimeout(timer)
  if (value !== LATE) return value
  promise.then(onLate, () => {})
  return fallback
}

function sortedByPrompt(list) {
  return list.sort((a, b) => (b.time?.busy || b.time?.created || 0) - (a.time?.busy || a.time?.created || 0))
}

function mergedEvents(req, res, { upstream, auth, copilot }) {
  req.setTimeout(0)
  res.setTimeout(0)
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-store",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  })
  const write = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`)
  const onEvent = (event) => write(event)
  copilot.on("event", onEvent)
  let upstreamReq
  let retry
  let closed = false
  let down = false
  const cleanup = () => {
    closed = true
    copilot.off("event", onEvent)
    clearTimeout(retry)
    upstreamReq?.destroy()
  }
  res.on("close", cleanup)
  const headers = {}
  for (const name of FORWARD_REQUEST) if (req.headers[name]) headers[name] = req.headers[name]
  if (auth) headers.authorization = auth
  // While OpenCode is down, the stream stays open for Copilot events and tries OpenCode
  // again. The browser shows OpenCode as disconnected until OpenCode sends server.connected.
  const unavailable = () => {
    if (closed) return
    if (!down) write({ type: "opencode.disconnected", data: {} })
    down = true
    retry = setTimeout(connectUpstream, 5000)
  }
  const connectUpstream = () => {
    if (closed) return
    upstreamReq = http.request(new URL("/api/event", upstream), { method: "GET", headers }, (upstreamRes) => {
      if (upstreamRes.statusCode !== 200) {
        upstreamRes.resume()
        unavailable()
        return
      }
      down = false
      pipeUpstreamEvents(upstreamRes, res, unavailable)
    })
    upstreamReq.on("error", unavailable)
    upstreamReq.end()
  }
  connectUpstream()
}

function pipeUpstreamEvents(upstreamRes, res, onLost) {
  let buffer = ""
  let lost = false
  const lose = () => {
    if (lost) return
    lost = true
    onLost()
  }
  upstreamRes.setEncoding("utf8")
  upstreamRes.on("data", (chunk) => {
    buffer += chunk
    const end = buffer.lastIndexOf("\n\n")
    if (end === -1) return
    res.write(buffer.slice(0, end + 2))
    buffer = buffer.slice(end + 2)
  })
  upstreamRes.on("error", lose)
  upstreamRes.on("close", lose)
}

// A running OpenCode server is the first backend. A Copilot-only setup must not show an
// OpenCode choice that cannot answer.
function probeOpenCode(upstream, auth) {
  return new Promise((resolve) => {
    const headers = {}
    if (auth) headers.authorization = auth
    const request = http.get(new URL("/api/info", upstream), { headers }, (response) => {
      response.on("error", () => resolve(false))
      response.on("aborted", () => resolve(false))
      response.resume()
      resolve(response.statusCode === 200)
    })
    request.setTimeout(1500, () => {
      request.destroy()
      resolve(false)
    })
    request.on("error", () => resolve(false))
  })
}

async function handleBackends(res, { upstream, auth, copilot }) {
  const [opencode, status] = await Promise.all([
    probeOpenCode(upstream, auth),
    copilot ? copilot.status() : null,
  ])
  const available = Boolean(status) && !status.error
  const backends = [{ id: "opencode", available: opencode }]
  if (copilot) backends.push({ id: "copilot", available, connected: Boolean(status?.connected) })
  sendJson(res, 200, {
    backends,
    opencode: { available: opencode },
    copilot: {
      available,
      connected: Boolean(status?.connected),
      ...(copilot ? { permissionMode: copilot.permissionMode } : {}),
      ...(status?.error ? { error: status.error } : {}),
    },
  })
}

// The diagnostics text goes to a bug report. It carries counts and states
// only, never a secret value, a user name, a path, or session content.
async function handleDiagnostics(req, res, { upstream, auth, copilot, webAccess, currentSourceRoots, versionInfo }) {
  if (req.method !== "GET") return sendJson(res, 405, { error: "Method not allowed" })
  const url = new URL(req.url, "http://localhost")
  const [opencode, status] = await Promise.all([
    probeOpenCode(upstream, auth),
    copilot ? copilot.status() : null,
  ])
  let roots = 0
  try { roots = currentSourceRoots().length } catch { roots = 0 }
  const access = webAccess ? webAccess.settings() : { enabled: false, passwordSet: false, setupPending: false }
  const diagnostics = buildDiagnostics({
    webVersion: versionInfo.version,
    gitCommit: versionInfo.commit,
    dirty: versionInfo.dirty,
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    time: new Date().toISOString(),
    backends: {
      opencode,
      copilot: copilot
        ? { state: status?.error ? "missing" : "available", connected: Boolean(status?.connected) }
        : { state: "off", connected: false },
    },
    access: {
      enabled: Boolean(access.enabled),
      passwordSet: Boolean(access.passwordSet),
      setupPending: Boolean(access.setupPending),
    },
    sourceViewer: { count: roots },
    browser: url.searchParams.get("browser") || "",
  })
  return sendJson(res, 200, { diagnostics, text: formatDiagnostics(diagnostics) })
}

// Returns true when the request belongs to the Copilot adapter or needs data from both backends.
async function handleMerged(req, res, { upstream, auth, copilot }) {
  const url = new URL(req.url, "http://localhost")
  const pathname = url.pathname
  const query = Object.fromEntries(url.searchParams)
  if (pathname === "/web/backends") {
    await handleBackends(res, { upstream, auth, copilot })
    return true
  }
  if (copilot && pathname === "/web/copilot/permission-mode") {
    if (req.method === "GET") {
      sendJson(res, 200, { mode: copilot.permissionMode })
      return true
    }
    if (req.method === "PUT") {
      if (!sameOrigin(req)) {
        sendJson(res, 403, { error: "Cross-origin request rejected" })
        return true
      }
      try {
        const body = JSON.parse((await readBody(req)) || "{}")
        sendJson(res, 200, { mode: copilot.setPermissionMode(body.mode) })
      } catch (error) {
        sendJson(res, error instanceof SyntaxError ? 400 : error.status || 400, { error: error instanceof SyntaxError ? "Invalid JSON" : error.message })
      }
      return true
    }
  }
  if (!copilot || !pathname.startsWith("/api/")) return false
  if (pathname === "/api/event" && req.method === "GET") {
    mergedEvents(req, res, { upstream, auth, copilot })
    return true
  }
  if (pathname === "/api/session/active" && req.method === "GET") {
    const body = await upstreamOrEmpty(req, upstream, auth, { data: {} })
    body.data = { ...(body.data || {}), ...copilot.activeSessions() }
    sendJson(res, 200, body)
    return true
  }
  if (pathname === "/api/session" && req.method === "GET") {
    // Copilot CLI does not expose child sessions; do not merge root sessions into this query.
    if (query.parentID && query.parentID !== "null") {
      if (isCopilotId(query.parentID)) sendJson(res, 200, { data: [], cursor: { next: null } })
      else proxy(req, res, upstream, auth)
      return true
    }
    const limit = Number(query.limit)
    if (req.headers["x-opencode-web-session-window"] !== "1" || !Number.isSafeInteger(limit) || limit <= 0 || query.cursor) {
      const body = await upstreamOrEmpty(req, upstream, auth, { data: [] })
      const extra = await withinCopilotWait(copilot.listSessions(query), [], () =>
        copilot.emit("event", { type: "copilot.sessions.updated", data: {} }),
      )
      const merged = sortedByPrompt([...(body.data || []), ...extra])
      body.data = Number.isSafeInteger(limit) && limit > 0 ? merged.slice(0, limit) : merged
      sendJson(res, 200, body)
      return true
    }
    const [source, extra] = await Promise.all([
      upstreamSessionWindow(req, upstream, auth, limit + 1),
      withinCopilotWait(copilot.listSessions({ ...query, limit: limit + 1 }), [], () =>
        copilot.emit("event", { type: "copilot.sessions.updated", data: {} }),
      ),
    ])
    const merged = sortedByPrompt([...source.sessions, ...extra])
    const body = { ...source.body, data: merged.slice(0, limit), more: merged.length > limit || source.more }
    delete body.cursor
    sendJson(res, 200, body)
    return true
  }
  if (pathname === "/api/model" && req.method === "GET") {
    const body = await upstreamOrEmpty(req, upstream, auth, { data: [] })
    const extra = await withinCopilotWait(copilot.models(), [], () =>
      copilot.emit("event", { type: "model.updated", data: {} }),
    )
    const list = Array.isArray(body.data) ? body.data : Array.isArray(body) ? body : []
    sendJson(res, 200, { ...(Array.isArray(body) ? {} : body), data: [...list, ...extra] })
    return true
  }
  if (pathname === "/api/permission/request" && req.method === "GET") {
    const body = await upstreamOrEmpty(req, upstream, auth, { data: [] })
    const directory = query["location[directory]"]
    const extra = copilot
      .pendingPermissions()
      .filter((item) => !directory || item.location?.directory === directory)
    body.data = [...(body.data || []), ...extra]
    sendJson(res, 200, body)
    return true
  }
  const isCopilotRoute = /^\/api\/session\/cop_/.test(pathname)
  const isCreate = pathname === "/api/session" && req.method === "POST"
  if (!isCopilotRoute && !isCreate) return false
  if (req.method !== "GET" && req.method !== "HEAD" && !sameOrigin(req)) {
    sendJson(res, 403, { error: "Cross-origin request rejected" })
    return true
  }
  let text = ""
  if (req.method !== "GET" && req.method !== "HEAD") {
    try {
      text = await readBody(req)
    } catch (error) {
      sendJson(res, error.status || 400, { error: error.message })
      return true
    }
  }
  let body = {}
  if (text) {
    try {
      body = JSON.parse(text)
    } catch {
      sendJson(res, 400, { error: "Invalid JSON" })
      return true
    }
  }
  if (isCreate) {
    const wantsCopilot = body.backend === "copilot" || body.model?.providerID === COPILOT_PROVIDER
    if (!wantsCopilot) {
      proxy(req, res, upstream, auth, text)
      return true
    }
    try {
      sendJson(res, 200, { data: await copilot.createSession(body) })
    } catch (error) {
      sendJson(res, error.status || 500, { error: error.message })
    }
    return true
  }
  try {
    const result = await copilot.route({ method: req.method, pathname, query, body })
    sendJson(res, result.status, result.json)
  } catch (error) {
    sendJson(res, error.status || 500, { error: error.message })
  }
  return true
}

function sameOriginRequest(req) {
  if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return false
  const site = req.headers["sec-fetch-site"]
  return !site || site === "none" || site === "same-origin"
}

function redirect(res, location) {
  res.writeHead(302, { location, "cache-control": "no-store" })
  res.end()
}

async function authorizeWebRequest(req, res, url, allows, frameAncestor, webAccess) {
  if (!localRequest(req)) return send(res, 403, "Local access only")
  const site = req.headers["sec-fetch-site"]
  // Let other origins link to the app home, not its data.
  const openHome = req.method === "GET" && url.pathname === "/" && req.headers["sec-fetch-mode"] === "navigate"
  if ((req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) ||
      (site && site !== "none" && site !== "same-origin" && !openHome)) {
    return send(res, 403, "Cross-origin request rejected")
  }
  if (await allows(req.headers.authorization || "", req.headers.cookie || "")) return true
  if (webAccess && !webAccess.settings().passwordSet) {
    const navigate = req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html") &&
      req.headers["sec-fetch-mode"] === "navigate"
    if (navigate) {
      redirect(res, "/login")
      return false
    }
    return send(res, 401, "OpenCode Web login required. Restart opencode-web to print a new login link.")
  }
  // The frame needs its own login challenge when the browser separates credentials.
  if (frameAncestor && openHome && site === "same-site" && req.headers["sec-fetch-dest"] === "iframe") {
    allowAppHomeFrame(req, res, url, frameAncestor)
  }
  res.setHeader("www-authenticate", 'Basic realm="OpenCode Web", charset="UTF-8"')
  send(res, 401, "OpenCode Web login required")
}

const LOGIN_CSP = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

function serveLoginAsset(req, res, publicDir, name, type, csp = true) {
  if (!localRequest(req)) return send(res, 403, "Local access only")
  if (req.method !== "GET") return send(res, 405, "Method not allowed")
  fs.readFile(path.join(publicDir, name), (error, data) => {
    if (error) return send(res, 500, "Could not load login page")
    res.writeHead(200, {
      "content-type": type,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      ...(csp ? { "content-security-policy": LOGIN_CSP } : {}),
    })
    res.end(data)
  })
}

async function handleWebLogin(req, res, access) {
  if (!localRequest(req)) return sendJson(res, 403, { error: "Local access only" })
  if (!sameOriginRequest(req)) return sendJson(res, 403, { error: "Cross-origin request rejected" })
  if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" })
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) {
    return sendJson(res, 415, { error: "Expected JSON" })
  }
  let body
  try { body = JSON.parse(await readBody(req, 4096) || "{}") }
  catch (error) {
    return sendJson(res, error instanceof SyntaxError ? 400 : error.status || 400,
      { error: error instanceof SyntaxError ? "Invalid JSON" : error.message })
  }
  const session = access.exchangeLoginToken(body?.token)
  if (!session) return sendJson(res, 401, { error: "The login link is invalid, expired, or already used" })
  res.setHeader("set-cookie", createSessionCookieHeader(session))
  return sendJson(res, 200, { ok: true })
}

function handleWebLogout(req, res, access) {
  if (!localRequest(req)) return sendJson(res, 403, { error: "Local access only" })
  if (!sameOriginRequest(req)) return sendJson(res, 403, { error: "Cross-origin request rejected" })
  if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed" })
  access.logout(req.headers.cookie || "")
  res.setHeader("set-cookie", clearSessionCookieHeader())
  sendJson(res, 200, { ok: true })
}

async function handleAccessSettings(req, res, access, activeResponses) {
  if (!access) return send(res, 404, "Access settings are unavailable")
  if (req.method === "GET") {
    return sendJson(res, 200, { ...access.settings(), session: access.sessionActive(req.headers.cookie || "") })
  }
  if (req.method !== "PUT") return send(res, 405, "Method not allowed")
  if (req.headers.origin !== `http://${req.headers.host}`) return send(res, 403, "Same-origin request required")
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) return send(res, 415, "Expected JSON")
  let body
  try { body = JSON.parse(await readBody(req, 65536)) }
  catch (error) { return send(res, error.status || 400, error.status ? error.message : "Invalid JSON") }
  try { await access.update(body, req.headers.cookie || "") }
  catch (error) {
    if (!error.status) console.error("Could not save web access settings:", error.code || error.name)
    return send(res, error.status || 500, error.status ? error.message : "Could not save web access settings")
  }
  for (const response of activeResponses) if (response !== res) response.destroy()
  return sendJson(res, 200, { ...access.settings(), session: access.sessionActive(req.headers.cookie || "") })
}

async function handleSourceRoots(req, res, access, sourceRoots, onSourceRootsChanged) {
  if (!access || !sourceRoots) return send(res, 404, "Source directory settings are unavailable")
  if (req.method === "GET") return sendJson(res, 200, sourceRoots.settings())
  if (req.method !== "PUT") return send(res, 405, "Method not allowed")
  if (req.headers.origin !== `http://${req.headers.host}`) return send(res, 403, "Same-origin request required")
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) return send(res, 415, "Expected JSON")
  let body
  try { body = JSON.parse(await readBody(req, 65536)) }
  catch (error) { return send(res, error.status || 400, error.status ? error.message : "Invalid JSON") }
  if (!await access.verifyPassword(body?.currentPassword)) {
    return send(res, 403, access.settings().passwordSet
      ? "Current password is incorrect"
      : "Set a browser password before saving source directories")
  }
  try {
    sourceRoots.update(body?.roots, body?.revision, body?.allowUntracked === undefined ? [] : body.allowUntracked)
    onSourceRootsChanged?.()
  } catch (error) {
    if (!error.status) console.error("Could not save source directories:", error.code || error.name)
    return send(res, error.status || 500, error.status ? error.message : "Could not save source directories")
  }
  return sendJson(res, 200, sourceRoots.settings())
}

async function handleRequest(req, res, context) {
  const { publicDir, pagesDir, upstream, auth, pickDirectory, pinsFile, copilot, sourceViewerPort, reportRoots, currentSourceRoots } = context
  let url
  try { url = new URL(req.url, "http://localhost") }
  catch { return send(res, 400, "Invalid request target") }
  const sourceRoots = currentSourceRoots()
  if (url.pathname === "/health" && req.method === "GET") return sendJson(res, 200, { ok: true })
  if (context.webAccess) {
    if (url.pathname === "/login") return serveLoginAsset(req, res, publicDir, "login.html", MIME[".html"])
    if (url.pathname === "/login.js") return serveLoginAsset(req, res, publicDir, "login.js", MIME[".js"], false)
    if (url.pathname === "/web/login") return handleWebLogin(req, res, context.webAccess)
    if (url.pathname === "/web/logout") return handleWebLogout(req, res, context.webAccess)
  }
  if (context.allowsWeb && !await authorizeWebRequest(req, res, url, context.allowsWeb, context.frameAncestor, context.webAccess)) return
  if (res.destroyed) return
  if (url.pathname === "/web/version" && req.method === "GET") return sendJson(res, 200, { version: context.versionInfo.label })
  if (url.pathname === "/web/diagnostics") return handleDiagnostics(req, res, context)
  if (url.pathname === "/web/access") return handleAccessSettings(req, res, context.webAccess, context.activeResponses)
  if (url.pathname === "/web/source-roots") return handleSourceRoots(req, res, context.webAccess, context.sourceRootSettings, context.onSourceRootsChanged)
  if (url.pathname === "/open-local") {
    if (!isLoopback(req)) return send(res, 403, "Local access only")
    if (req.method !== "GET") return send(res, 405, "Method not allowed")
    const uri = url.searchParams.get("uri") || ""
    let file
    try { file = fileURLToPath(uri) }
    catch { return send(res, 400, "Invalid local file URI") }
    if (!PAGE_EXT.has(path.extname(file).toLowerCase())) return send(res, 400, "Not an HTML file")
    const report = !sourceRoots.some((root) => pathInside(root, file)) && reportRoots.some((root) => pathInside(root, file))
    const location = report ? `/file?uri=${encodeURIComponent(uri)}` : `/source?path=${encodeURIComponent(file)}`
    res.writeHead(302, { location, "cache-control": "no-store", "referrer-policy": "no-referrer" })
    return res.end()
  }
  if (url.pathname === "/source" || url.pathname.startsWith("/source/")) {
    if (!isLoopback(req)) return send(res, 403, "Local access only")
    if (url.pathname !== "/source" || req.method !== "GET") return send(res, 404, "Not found")
    const viewerPort = typeof sourceViewerPort === "function" ? sourceViewerPort() : sourceViewerPort
    if (!viewerPort) return send(res, 503, "Source viewer is disabled. Configure approved workspace roots.")
    res.writeHead(302, { location: `http://127.0.0.1:${viewerPort}/source${url.search}`, "cache-control": "no-store", "referrer-policy": "no-referrer" })
    return res.end()
  }
  if (url.pathname === "/web/backends" || url.pathname === "/web/copilot/permission-mode" || (copilot && url.pathname.startsWith("/api/"))) {
    handleMerged(req, res, context)
      .then((handled) => {
        if (!handled) route()
      })
      .catch((error) => {
        if (res.headersSent) return res.end()
        sendJson(res, error.status || 500, { error: error.message })
      })
    return
  }
  route()
  function route() {
    dispatch(req, res, { publicDir, pagesDir, upstream, auth, pickDirectory, pinsFile, sourceRoots,
      frameAncestor: context.frameAncestor })
  }
}

function dispatch(req, res, { publicDir, pagesDir, upstream, auth, pickDirectory, pinsFile, sourceRoots, frameAncestor }) {
  const url = new URL(req.url, "http://localhost")
  if (url.pathname === "/picker/directory") return handleDirectoryPicker(req, res, pickDirectory)
  if (url.pathname === "/web/pins") return handlePins(req, res, pinsFile)
  if (url.pathname === "/file") return serveLocalFile(req, res, pagesDir, sourceRoots)
  if (url.pathname.startsWith("/api/")) return proxy(req, res, upstream, auth)
  return serveStatic(req, res, publicDir, frameAncestor)
}

function readFrameAncestor() {
  try {
    return readPrivateCredential(webSettingsFile("frame-ancestor"), 128).trim()
  } catch (error) {
    if (error.code === "ENOENT") return null
    throw error
  }
}

export function createServer({
  publicDir = defaultPublicDir,
  pagesDir = process.env.OPENCODE_WEB_PAGES_DIR || defaultPagesDir,
  upstreamUrl = process.env.OPENCODE_URL || "http://127.0.0.1:49374",
  password = readPassword(),
  webToken,
  webAccess,
  frameAncestor = null,
  pickDirectory = pickNativeDirectory,
  pinsFile = defaultPinsFile(),
  copilot = null,
  sourceViewerPort = null,
  sourceRoots = [],
  expectedRealRoots,
  sourceRootSettings = null,
  onSourceRootsChanged = null,
  versionInfo = null,
} = {}) {
  const diagnosticsVersion = versionInfo || (cachedVersionInfo ||= webVersionInfo())
  if (frameAncestor !== null) {
    const url = URL.parse(frameAncestor)
    if (!url?.port || url.protocol !== "http:" || url.origin !== frameAncestor ||
        !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
      throw new Error("frame-ancestor must be one HTTP loopback origin with an explicit non-default port")
    }
  }
  const upstream = new URL(upstreamUrl)
  const auth = password
    ? "Basic " + Buffer.from(`opencode:${password}`).toString("base64")
    : undefined
  const webAuthorization = webToken === undefined ? null : Buffer.from(`Basic ${Buffer.from(`opencode-web:${webToken}`).toString("base64")}`)
  const allowsWeb = webAccess?.allows || (webAuthorization && ((value) => {
    const supplied = Buffer.from(value)
    return supplied.length === webAuthorization.length && timingSafeEqual(supplied, webAuthorization)
  }))
  const activeResponses = new Set()
  const approvedSourceRoots = sourceRoots.flatMap((root, index) => {
    const input = path.resolve(root)
    const real = fs.realpathSync(input)
    if (expectedRealRoots && real !== expectedRealRoots[index]) throw new Error("Source directory target changed during startup")
    return input === real ? [input] : [input, real]
  })
  const currentSourceRoots = () => sourceRootSettings
    ? sourceRootSettings.activeRoots().flatMap((root) => root.input === root.real ? [root.input] : [root.input, root.real])
    : approvedSourceRoots
  const reportRoot = path.resolve(pagesDir)
  const reportRoots = [reportRoot]
  try {
    const real = fs.realpathSync(reportRoot)
    if (real !== reportRoot) reportRoots.push(real)
  } catch { /* The report route reports an unavailable directory when used. */ }
  const server = http.createServer((req, res) => {
    res.setHeader("cache-control", "no-store")
    res.setHeader("x-content-type-options", "nosniff")
    res.setHeader("x-frame-options", "DENY")
    if (webAccess) {
      activeResponses.add(res)
      res.once("close", () => activeResponses.delete(res))
    }
    handleRequest(req, res, { publicDir, pagesDir, upstream, auth, allowsWeb, webAccess, frameAncestor, activeResponses, pickDirectory, pinsFile, copilot, sourceViewerPort, sourceRootSettings, onSourceRootsChanged, currentSourceRoots, reportRoots, versionInfo: diagnosticsVersion }).catch(() => {
      if (!res.headersSent) send(res, 500, "OpenCode Web request failed")
      else res.destroy()
    })
  })
  server.on("close", () => copilot?.close())
  server.requestTimeout = 0
  server.headersTimeout = 60_000
  server.keepAliveTimeout = 65_000
  return server
}

function printFirstUseHint(origin, webAccess) {
  if (!webAccess.settings().setupPending) return
  const token = webAccess.issueLoginToken()
  console.log(`First use: open ${origin}/login#login=${token}`)
  console.log(`This one-time link expires in ${LOGIN_TOKEN_TTL_MINUTES} minutes.`)
  console.log("Set a browser password in Settings > Access. If you skip it, setup stays pending and each server start prints a new link.")
}

export function start() {
  const host = process.env.OPENCODE_WEB_HOST || "127.0.0.1"
  if (!["127.0.0.1", "::1", "localhost"].includes(host)) throw new Error("OPENCODE_WEB_HOST must be a loopback address")
  const port = readPort(process.env.OPENCODE_WEB_PORT || 5173)
  const upstreamUrl = process.env.OPENCODE_URL || "http://127.0.0.1:49374"
  const password = readPassword()
  const settingsDir = webSettingsDir()
  const webAccess = openWebAccess(settingsDir)
  const frameAncestor = readFrameAncestor()
  const copilot = createCopilotBackend()
  const defaults = (process.env.OPENCODE_WEB_SOURCE_ROOTS || "").split(path.delimiter).filter(Boolean)
  const sourceRootSettings = openSourceRoots(settingsDir, defaults)
  const { inactive } = sourceRootSettings.settings()
  if (inactive.length) console.error(`Source directories unavailable or changed; disabled until fixed: ${inactive.join(", ")}`)
  const sourcePort = readPort(process.env.OPENCODE_WEB_SOURCE_PORT || 5174, "OPENCODE_WEB_SOURCE_PORT")
  const sourceServer = createSourceServer({
    getAccess: () => ({
      roots: sourceRootSettings.activeRoots(),
      untrackedDirectories: sourceRootSettings.activeAllowUntracked(),
    }),
    publicDir: defaultPublicDir, allows: webAccess.allows,
    allowUntracked: process.env.OPENCODE_WEB_SOURCE_UNTRACKED === "1",
  })
  let sourceListening = false
  let mainListening = false
  const listenMain = () => {
    if (mainListening) return
    mainListening = true
    server.listen(port, host, () => {
      server.off("error", handleListenError)
      console.log(`opencode web on ${localOrigin(host, port)}`)
      console.log(`upstream ${upstreamUrl} ${password ? "(password found)" : "(no password)"}`)
      console.log(copilot ? "copilot cli backend on (OPENCODE_WEB_COPILOT=off disables it)" : "copilot cli backend off")
      if (sourceListening) console.log(`source viewer on http://127.0.0.1:${sourcePort}`)
      printFirstUseHint(localOrigin(host, port), webAccess)
    })
  }
  const onSourceError = (error) => {
    sourceListening = false
    if (!mainListening) copilot?.close()
    if (error.code === "EADDRINUSE") {
      isRunningWeb(localOrigin(host, port)).then((running) => {
        if (running) console.log(`opencode web is already running at ${localOrigin(host, port)}`)
        else {
          console.error(`Source viewer cannot listen on 127.0.0.1:${sourcePort}: ${error.message}`)
          process.exitCode = 1
        }
      })
    } else {
      console.error(`Source viewer cannot listen on 127.0.0.1:${sourcePort}: ${error.message}`)
      process.exitCode = 1
    }
  }
  const ensureSourceServer = () => {
    if (sourceListening || sourceServer.listening) return
    if (!sourceRootSettings.activeRoots().length) return
    sourceListening = true
    sourceServer.once("error", onSourceError)
    sourceServer.listen(sourcePort, "127.0.0.1", () => {
      if (mainListening) console.log(`source viewer on http://127.0.0.1:${sourcePort}`)
      else listenMain()
    })
  }
  const server = createServer({
    upstreamUrl, password, webAccess, frameAncestor, copilot, sourceRootSettings,
    sourceViewerPort: () => sourceListening ? sourcePort : null,
    onSourceRootsChanged: ensureSourceServer,
  })
  const handleListenError = (error) => {
    if (sourceServer.listening) sourceServer.close()
    reportListenError(error, host, port)
  }
  server.once("error", handleListenError)
  server.on("close", () => {
    if (sourceServer.listening) sourceServer.close()
  })
  if (sourceRootSettings.activeRoots().length) ensureSourceServer()
  else listenMain()
  return server
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url
if (isMain) {
  try {
    start()
  } catch (error) {
    console.error(`opencode web: ${error.message}`)
    process.exitCode = 1
  }
}
