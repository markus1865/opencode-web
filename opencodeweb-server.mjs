#!/usr/bin/env node
import http from "node:http"
import fs from "node:fs"
import path from "node:path"
import os from "node:os"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { fileURLToPath, pathToFileURL } from "node:url"
import { composeApp, composeIndex } from "./compose.mjs"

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
  "cache-control",
  "etag",
  "last-modified",
  "content-disposition",
  "accept-ranges",
  "content-range",
]

function configHome() {
  const dir = process.env.XDG_CONFIG_HOME
  // The XDG spec says to ignore a relative directory.
  if (dir && path.isAbsolute(dir)) return dir
  return path.join(os.homedir(), ".config")
}

function stateHome() {
  const dir = process.env.XDG_STATE_HOME
  if (dir && path.isAbsolute(dir)) return dir
  return path.join(os.homedir(), ".local", "state")
}

const defaultPinsFile = () => path.join(stateHome(), "opencode-web", "pins.json")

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
  res.writeHead(status, { "content-type": type, "cache-control": "no-cache" })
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

function readPort(value) {
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`OPENCODE_WEB_PORT must be a port number: ${value}`)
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

function serveStatic(req, res, publicDir) {
  const url = new URL(req.url, "http://localhost")
  let name = decodeURIComponent(url.pathname)
  if (name === "/") name = "/index.html"
  if (name === "/index.html") {
    try {
      return send(res, 200, composeIndex(publicDir), MIME[".html"])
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
      "cache-control": "no-cache",
      "content-length": stat.size,
    })
    fs.createReadStream(file).pipe(res)
  })
}

function serveLocalFile(req, res, pagesDir) {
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
    }
    fs.stat(real, (err, stat) => {
      if (err || !stat.isFile()) return send(res, 404, "not found")
      if (stat.size > 25 * 1024 * 1024) return send(res, 413, "file too large")
      const headers = {
        "content-type": MIME[ext] || "application/octet-stream",
        "cache-control": "no-cache",
        "content-length": stat.size,
      }
      if (page) headers["content-security-policy"] = PAGE_CSP
      res.writeHead(200, headers)
      fs.createReadStream(real).pipe(res)
    })
  })
}

function proxy(req, res, upstream, auth) {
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
    res.writeHead(upstreamRes.statusCode || 502, out)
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
  else req.pipe(upstreamReq)
}

function handleRequest(req, res, { publicDir, pagesDir, upstream, auth, pickDirectory, pinsFile }) {
  const url = new URL(req.url, "http://localhost")
  if (url.pathname === "/health") {
    return send(res, 200, JSON.stringify({ ok: true, upstream: upstream.origin }), "application/json")
  }
  if (url.pathname === "/picker/directory") return handleDirectoryPicker(req, res, pickDirectory)
  if (url.pathname === "/web/pins") return handlePins(req, res, pinsFile)
  if (url.pathname === "/file") return serveLocalFile(req, res, pagesDir)
  if (url.pathname.startsWith("/api/")) return proxy(req, res, upstream, auth)
  return serveStatic(req, res, publicDir)
}

export function createServer({
  publicDir = defaultPublicDir,
  pagesDir = process.env.OPENCODE_WEB_PAGES_DIR || defaultPagesDir,
  upstreamUrl = process.env.OPENCODE_URL || "http://127.0.0.1:49374",
  password = readPassword(),
  pickDirectory = pickNativeDirectory,
  pinsFile = defaultPinsFile(),
} = {}) {
  const upstream = new URL(upstreamUrl)
  const auth = password
    ? "Basic " + Buffer.from(`opencode:${password}`).toString("base64")
    : undefined
  const server = http.createServer((req, res) => {
    handleRequest(req, res, { publicDir, pagesDir, upstream, auth, pickDirectory, pinsFile })
  })
  server.requestTimeout = 0
  server.headersTimeout = 60_000
  server.keepAliveTimeout = 65_000
  return server
}

export function start() {
  const host = process.env.OPENCODE_WEB_HOST || "127.0.0.1"
  const port = readPort(process.env.OPENCODE_WEB_PORT || 5173)
  const upstreamUrl = process.env.OPENCODE_URL || "http://127.0.0.1:49374"
  const password = readPassword()
  const server = createServer({ upstreamUrl, password })
  const handleListenError = (error) => reportListenError(error, host, port)
  server.once("error", handleListenError)
  server.listen(port, host, () => {
    server.off("error", handleListenError)
    console.log(`opencode web on http://${host}:${port}`)
    console.log(`upstream ${upstreamUrl} ${password ? "(password found)" : "(no password)"}`)
  })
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
