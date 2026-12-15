import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import os from "node:os"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { TextDecoder } from "node:util"

const runFile = promisify(execFile)
const MAX_SOURCE_BYTES = 1024 * 1024
const TOKEN_FILE = path.join(os.homedir(), ".config", "opencode-web", "source-viewer-token")
const MAX_SOURCE_LINES = 20000
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"

function send(res, status, body, type = "text/plain; charset=utf-8", extra = {}) {
  res.writeHead(status, {
    "content-type": type,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "content-security-policy": CSP,
    ...extra,
  })
  res.end(body)
}

function tokenFile(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const dir = fs.lstatSync(path.dirname(file))
  if (!dir.isDirectory() || dir.isSymbolicLink() || dir.uid !== process.getuid() || (dir.mode & 0o077)) {
    throw new Error("Source viewer token directory must be owned by the user and private")
  }
  try {
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600)
    try { fs.writeFileSync(fd, crypto.randomBytes(32).toString("hex")) } finally { fs.closeSync(fd) }
  } catch (error) {
    if (error.code !== "EEXIST") throw error
  }
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.size !== 64) {
      throw new Error("Source viewer token must be an owner-only regular file")
    }
    const value = fs.readFileSync(fd, "utf8")
    if (!/^[0-9a-f]{64}$/.test(value)) throw new Error("Invalid source viewer token")
    return value
  } finally { fs.closeSync(fd) }
}

function localRequest(req) {
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress)) return false
  const port = req.socket.localPort
  return ["127.0.0.1", "localhost", "[::1]"].some((host) => req.headers.host === `${host}:${port}`)
}

function sameOrigin(req) {
  return req.headers.origin === `http://${req.headers.host}`
}

function within(root, file) {
  return file.startsWith(root + path.sep)
}

async function tracked(directory, name) {
  try {
    const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0" }
    delete env.GIT_DIR
    delete env.GIT_WORK_TREE
    delete env.GIT_INDEX_FILE
    const { stdout } = await runFile("git", ["-C", directory, "-c", "core.fsmonitor=false", "--literal-pathspecs", "ls-files", "-z", "--error-unmatch", "--", name], {
      encoding: "utf8", timeout: 5000, maxBuffer: 64 * 1024,
      env,
    })
    const entries = stdout.split("\0").filter(Boolean)
    return entries.length > 0 && entries.every((entry) => entry === name)
  } catch (error) {
    if (error.code === 1) return false
    throw error
  }
}

async function readSource(roots, requested, allowUntracked) {
  if (process.platform !== "linux") throw Object.assign(new Error("Secure source reading is supported on Linux only"), { status: 501 })
  if (!path.isAbsolute(requested) || requested.includes("\0") || requested.split("/").includes("..")) {
    throw Object.assign(new Error("Invalid source path"), { status: 400 })
  }
  // Resolve the workspace itself, but do not follow a symlink within it.
  const root = roots.find((item) => within(item.input, requested) || within(item.real, requested))
  if (!root) throw Object.assign(new Error("File is outside approved workspaces"), { status: 403 })
  const base = within(root.input, requested) ? root.input : root.real
  const relative = path.relative(base, requested)
  const parts = relative.split(path.sep)
  if (parts.includes(".git")) throw Object.assign(new Error("Git internals are not available"), { status: 403 })
  let current = root.real
  for (const part of parts) {
    current = path.join(current, part)
    const stat = await fs.promises.lstat(current)
    if (stat.isSymbolicLink()) throw Object.assign(new Error("Symlinks are not allowed"), { status: 403 })
  }
  if (!allowUntracked && !(await tracked(path.dirname(current), path.basename(current)))) {
    throw Object.assign(new Error("File is not Git-tracked in this workspace"), { status: 403 })
  }
  const handle = await fs.promises.open(current, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw Object.assign(new Error("Not a regular file"), { status: 403 })
    if (stat.size > MAX_SOURCE_BYTES) throw Object.assign(new Error("File is too large"), { status: 413 })
    // Validate the opened descriptor, not just the path checked before open.
    const actual = await fs.promises.realpath(`/proc/self/fd/${handle.fd}`)
    if (!within(root.real, actual) || actual !== current) throw Object.assign(new Error("File changed during access"), { status: 403 })
    const buffer = Buffer.alloc(MAX_SOURCE_BYTES + 1)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    if (bytesRead > MAX_SOURCE_BYTES) throw Object.assign(new Error("File is too large"), { status: 413 })
    const bytes = buffer.subarray(0, bytesRead)
    if (bytes.includes(0)) throw Object.assign(new Error("Binary files are not supported"), { status: 415 })
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
      if (text.split("\n", MAX_SOURCE_LINES + 1).length > MAX_SOURCE_LINES) {
        throw Object.assign(new Error("File has too many lines"), { status: 413 })
      }
      return text
    }
    catch (error) {
      if (error.status) throw error
      throw Object.assign(new Error("File is not UTF-8 text"), { status: 415 })
    }
  } finally { await handle.close() }
}

export function createSourceViewer({ roots = [], token, tokenPath = TOKEN_FILE, allowUntracked = false, publicDir } = {}) {
  const approved = roots.map((root) => {
    if (!path.isAbsolute(root)) throw new Error("Source viewer roots must be absolute")
    const real = fs.realpathSync(root)
    if (real === path.parse(real).root) throw new Error("Source viewer root cannot be the filesystem root")
    if (!fs.statSync(real).isDirectory()) throw new Error("Source viewer root must be a directory")
    return { input: path.resolve(root), real }
  }).sort((a, b) => b.real.length - a.real.length)
  const secret = approved.length ? token || tokenFile(tokenPath) : null
  if (secret && !/^[0-9a-f]{64}$/.test(secret)) throw new Error("Invalid source viewer token")
  const sessions = new Set()

  return async function handleSource(req, res, url) {
    if (!localRequest(req)) return send(res, 403, "Local access only")
    if (!approved.length) return send(res, 503, "Source viewer is disabled. Configure approved workspace roots.")
    if (url.pathname === "/source") {
      if (req.method !== "GET") return send(res, 405, "Method not allowed")
      try { return send(res, 200, await fs.promises.readFile(path.join(publicDir, "source.html")), "text/html; charset=utf-8") }
      catch { return send(res, 500, "Could not load source viewer") }
    }
    if (url.pathname === "/source.js" || url.pathname === "/source.css") {
      if (req.method !== "GET") return send(res, 405, "Method not allowed")
      const type = url.pathname.endsWith(".js") ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8"
      try { return send(res, 200, await fs.promises.readFile(path.join(publicDir, url.pathname.slice(1))), type) }
      catch { return send(res, 500, "Could not load source viewer") }
    }
    if (url.pathname === "/source/login") {
      if (req.method !== "POST") return send(res, 405, "Method not allowed")
      if (!sameOrigin(req) || !/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) return send(res, 403, "Cross-origin request rejected")
      let body = ""
      for await (const chunk of req) {
        body += chunk
        if (body.length > 1024) return send(res, 413, "Request too large")
      }
      let supplied
      try { supplied = JSON.parse(body).token } catch { return send(res, 400, "Invalid request") }
      if (typeof supplied !== "string" || !/^[0-9a-f]{64}$/.test(supplied) ||
          !crypto.timingSafeEqual(Buffer.from(secret), Buffer.from(supplied))) return send(res, 401, "Invalid token")
      const session = crypto.randomBytes(32).toString("hex")
      sessions.add(session)
      return send(res, 200, JSON.stringify({ session }), "application/json; charset=utf-8")
    }
    if (url.pathname === "/source/data") {
      if (req.method !== "GET") return send(res, 405, "Method not allowed")
      if (req.headers.origin && !sameOrigin(req)) return send(res, 403, "Cross-origin request rejected")
      if (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin") return send(res, 403, "Cross-origin request rejected")
      const authorization = req.headers.authorization || ""
      if (!authorization.startsWith("Bearer ") || !sessions.has(authorization.slice(7))) return send(res, 401, "Authentication required")
      const requested = url.searchParams.get("path") || ""
      try {
        const text = await readSource(approved, requested, allowUntracked)
        return send(res, 200, JSON.stringify({ path: requested, text }), "application/json; charset=utf-8")
      } catch (error) {
        const status = error.status || (error.code === "ENOENT" ? 404 : 500)
        return send(res, status, status === 500 ? "Could not read source file" : error.message)
      }
    }
    return send(res, 404, "Not found")
  }
}

export function createSourceServer(options) {
  const viewer = createSourceViewer(options)
  return http.createServer((req, res) => {
    let url
    try { url = new URL(req.url, "http://localhost") }
    catch { return send(res, 400, "Invalid request target") }
    viewer(req, res, url).catch(() => {
      if (!res.headersSent) send(res, 500, "Source viewer error")
      else res.end()
    })
  })
}
