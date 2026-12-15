import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { TextDecoder } from "node:util"

const runFile = promisify(execFile)
const MAX_SOURCE_BYTES = 1024 * 1024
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

export function readPrivateCredential(file, maxBytes) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
      throw new Error("Credential must be an owner-only regular file")
    }
    if (stat.size > maxBytes) throw new Error("Credential file is too large")
    const bytes = fs.readFileSync(fd)
    if (bytes.length > maxBytes) throw new Error("Credential file is too large")
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
  } finally { fs.closeSync(fd) }
}

export function validateWebPassword(password) {
  // Keep the encoded credential below the HTTP header size limit.
  const maxBytes = 4096
  if (typeof password !== "string" || !password || Buffer.byteLength(password) > maxBytes || /[\x00-\x1f\x7f]/.test(password)) {
    throw new Error("Web password must be a non-empty single line of UTF-8 text up to 4096 bytes")
  }
  return password
}

export function localRequest(req) {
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

function contains(directory, target) {
  return target === directory || within(directory, target)
}

async function tracked(directory, name) {
  try {
    const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" }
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
    if (error.code === 128 && /not a git repository/i.test(String(error.stderr || ""))) {
      throw Object.assign(new Error("File is outside a Git repository. Allow untracked files for this approved directory to read it."), { status: 403 })
    }
    throw error
  }
}

async function readSource(roots, requested, untrackedDirectories, allowUntracked) {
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
  const untrackedAllowed = allowUntracked || untrackedDirectories.some((directory) =>
    within(directory.input, requested) || within(directory.real, requested) || within(directory.input, current) || within(directory.real, current))
  if (!untrackedAllowed && !(await tracked(path.dirname(current), path.basename(current)))) {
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

function normalizedRoots(roots, expectedRealRoots) {
  return roots.map((root, index) => {
    const rootPath = typeof root === "string" ? root : root?.path
    if (typeof rootPath !== "string" || !path.isAbsolute(rootPath)) throw new Error("Source viewer roots must be absolute")
    const real = fs.realpathSync(rootPath)
    if (expectedRealRoots && real !== expectedRealRoots[index]) throw new Error("Source directory target changed during startup")
    if (real === path.parse(real).root) throw new Error("Source viewer root cannot be the filesystem root")
    if (!fs.statSync(real).isDirectory()) throw new Error("Source viewer root must be a directory")
    return { input: path.resolve(rootPath), real }
  }).sort((a, b) => b.real.length - a.real.length)
}

function normalizedUntrackedDirectories(directories, roots) {
  return directories.map((directory) => {
    const directoryPath = typeof directory === "string" ? directory : directory?.input
    if (typeof directoryPath !== "string" || !path.isAbsolute(directoryPath)) throw new Error("Source viewer untracked directories must be absolute")
    const real = fs.realpathSync(directoryPath)
    if (real === path.parse(real).root) throw new Error("Source viewer untracked directory cannot be the filesystem root")
    if (!fs.statSync(real).isDirectory()) throw new Error("Source viewer untracked directory must be a directory")
    if (!roots.some((root) => contains(root.real, real))) throw new Error("Source viewer untracked directories must be inside approved roots")
    return { input: path.resolve(directoryPath), real }
  })
}

export function createSourceViewer({
  roots = [],
  expectedRealRoots,
  allows,
  allowUntracked = false,
  untrackedDirectories = [],
  getAccess,
  publicDir,
} = {}) {
  const fixedRoots = getAccess ? [] : normalizedRoots(roots, expectedRealRoots)
  const fixedUntracked = getAccess ? [] : normalizedUntrackedDirectories(untrackedDirectories, fixedRoots)
  if ((fixedRoots.length || getAccess) && typeof allows !== "function") throw new Error("A source viewer access policy is required")

  function loadAccess() {
    if (!getAccess) return { roots: fixedRoots, untrackedDirectories: fixedUntracked }
    const access = getAccess() || {}
    const currentRoots = Array.isArray(access.roots) ? [...access.roots].sort((a, b) => b.real.length - a.real.length) : []
    return { roots: currentRoots, untrackedDirectories: Array.isArray(access.untrackedDirectories) ? access.untrackedDirectories : [] }
  }

  function challenge(res) {
    return send(res, 401, "OpenCode Web login required", undefined, {
      "www-authenticate": 'Basic realm="OpenCode Web source viewer", charset="UTF-8"',
    })
  }

  return async function handleSource(req, res, url) {
    if (!localRequest(req)) return send(res, 403, "Local access only")
    const access = loadAccess()
    if (!access.roots.length) return send(res, 503, "Source viewer is disabled. Configure approved workspace roots.")
    if (!["/source", "/source.js", "/source.css", "/source/data"].includes(url.pathname)) return send(res, 404, "Not found")
    if (req.method !== "GET") return send(res, 405, "Method not allowed")
    const site = req.headers["sec-fetch-site"]
    const openViewer = url.pathname === "/source" && req.headers["sec-fetch-mode"] === "navigate"
    if ((req.headers.origin && !sameOrigin(req)) ||
        (site && site !== "same-origin" && !(url.pathname === "/source" && (site === "none" || openViewer)))) {
      return send(res, 403, "Cross-origin request rejected")
    }
    const authorization = req.headers.authorization || ""
    const cookie = req.headers.cookie || ""
    if (!await allows(authorization, cookie)) return challenge(res)
    if (url.pathname === "/source") {
      try { return send(res, 200, await fs.promises.readFile(path.join(publicDir, "source.html")), "text/html; charset=utf-8") }
      catch { return send(res, 500, "Could not load source viewer") }
    }
    if (url.pathname === "/source.js" || url.pathname === "/source.css") {
      const type = url.pathname.endsWith(".js") ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8"
      try { return send(res, 200, await fs.promises.readFile(path.join(publicDir, url.pathname.slice(1))), type) }
      catch { return send(res, 500, "Could not load source viewer") }
    }
    const requested = url.searchParams.get("path") || ""
    try {
      const text = await readSource(access.roots, requested, access.untrackedDirectories, allowUntracked)
      if (!await allows(authorization, cookie)) return challenge(res)
      return send(res, 200, JSON.stringify({ path: requested, text }), "application/json; charset=utf-8")
    } catch (error) {
      const status = error.status || (error.code === "ENOENT" ? 404 : 500)
      return send(res, status, status === 500 ? "Could not read source file" : error.message)
    }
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
