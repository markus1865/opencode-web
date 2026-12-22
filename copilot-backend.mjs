import { spawn } from "node:child_process"
import { EventEmitter } from "node:events"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import readline from "node:readline"
import { webStateFile } from "./settings.mjs"

export const COPILOT_PREFIX = "cop_"
export const COPILOT_PROVIDER = "copilot-cli"

const DEFAULT_CONTEXT = 200_000
const LIST_TTL = 2000
const START_TIMEOUT = 8000
const RETRY_AFTER = 30_000

const TOOL_NAMES = {
  read: "read",
  edit: "edit",
  delete: "delete",
  move: "move",
  search: "grep",
  execute: "bash",
  think: "think",
  fetch: "webfetch",
  switch_mode: "mode",
}

// What Copilot sessions may do without asking, by tool kind. Anything else still asks.
export const PERMISSION_MODES = ["ask", "reads", "edits", "all"]
const AUTO_KINDS = {
  ask: [],
  reads: ["read", "search", "think"],
  edits: ["read", "search", "think", "edit", "move"],
}

export function isCopilotId(id) {
  return typeof id === "string" && id.startsWith(COPILOT_PREFIX)
}

function httpError(status, message) {
  const error = new Error(message)
  error.status = status
  return error
}

export const defaultCopilotSessionDir = () =>
  path.join(process.env.COPILOT_HOME || path.join(os.homedir(), ".copilot"), "session-state")

export const defaultCopilotStateFile = () => webStateFile("copilot.json")

function contentText(items) {
  const out = []
  for (const item of items || []) {
    if (!item) continue
    if (item.type === "content" && item.content?.type === "text") out.push(item.content.text)
    else if (item.type === "content" && item.content?.type === "resource_link") out.push(item.content.uri)
    else if (item.type === "diff") out.push(`${item.path}\n${item.newText ?? ""}`)
    else if (item.type === "terminal") out.push(`terminal ${item.terminalId}`)
    else if (item.type === "text") out.push(item.text)
  }
  return out.join("\n")
}

function toolName(update) {
  return TOOL_NAMES[update.kind] || update.kind || "tool"
}

function toolDiffs(content) {
  return (content || [])
    .filter((item) => item?.type === "diff" && typeof item.path === "string")
    .map((item) => ({ file: item.path, oldText: item.oldText, newText: item.newText }))
}

export class CopilotBackend extends EventEmitter {
  #command
  #args
  #env
  #stateFile
  #sessionDir
  #child = null
  #ready = null
  #nextId = 0
  #pending = new Map()
  #records = new Map()
  #listedAt = 0
  #listing = null
  #saved = { titles: {}, archived: {}, hidden: [], models: null, permissionMode: "ask" }
  #permissions = new Map()
  #contextSize = DEFAULT_CONTEXT
  #error = null
  #failedAt = 0
  #closed = false

  constructor({
    command = process.env.COPILOT_BIN || "copilot",
    args = ["--acp"],
    env,
    stateFile = defaultCopilotStateFile(),
    sessionDir = defaultCopilotSessionDir(),
  } = {}) {
    super()
    this.#sessionDir = sessionDir
    this.#command = command
    this.#args = args
    this.#env = env
    this.#stateFile = stateFile
    try {
      const saved = JSON.parse(fs.readFileSync(stateFile, "utf8"))
      this.#saved = { titles: {}, archived: {}, hidden: [], models: null, permissionMode: "ask", ...saved }
      if (!PERMISSION_MODES.includes(this.#saved.permissionMode)) this.#saved.permissionMode = "ask"
    } catch {
      /* no saved state yet */
    }
  }

  /* ---------------------------------- process --------------------------------- */

  #ensure() {
    if (this.#closed) return Promise.reject(httpError(503, "Copilot CLI backend is closed"))
    if (this.#ready) return this.#ready
    if (this.#error && Date.now() - this.#failedAt < RETRY_AFTER) {
      return Promise.reject(httpError(503, this.#error))
    }
    this.#ready = this.#start().catch((error) => {
      this.#ready = null
      this.#error = error.message
      this.#failedAt = Date.now()
      throw error
    })
    return this.#ready
  }

  async #start() {
    const child = spawn(this.#command, this.#args, {
      stdio: ["pipe", "pipe", "ignore"],
      env: this.#env ? { ...process.env, ...this.#env } : process.env,
    })
    this.#child = child
    const failed = new Promise((_, reject) => {
      child.on("error", (error) => {
        if (this.#child === child) this.#child = null
        reject(httpError(503, `Cannot start Copilot CLI: ${error.message}`))
      })
    })
    failed.catch(() => {})
    child.once("exit", () => this.#onExit(child))
    child.stdin.on("error", () => {})
    readline.createInterface({ input: child.stdout }).on("line", (line) => this.#onLine(line))
    let timer
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(httpError(504, "Copilot CLI did not answer in time")), START_TIMEOUT)
      timer.unref()
    })
    try {
      await Promise.race([
        this.#request("initialize", { protocolVersion: 1, clientCapabilities: {} }, false),
        failed,
        timeout,
      ])
    } catch (error) {
      child.kill()
      throw error
    } finally {
      clearTimeout(timer)
    }
    this.#error = null
    this.emit("status")
  }

  #onExit(child) {
    if (this.#child !== child) return
    this.#child = null
    this.#ready = null
    for (const [, waiter] of this.#pending) waiter.reject(httpError(503, "Copilot CLI stopped"))
    this.#pending.clear()
    for (const rec of this.#records.values()) {
      rec.live = false
      rec.loaded = false
      if (rec.busy) this.#finishTurn(rec, "failed", undefined, "Copilot CLI stopped during the reply")
    }
    for (const [, permission] of this.#permissions) permission.resolve({ outcome: "cancelled" })
    this.#permissions.clear()
    this.emit("status")
  }

  #write(message) {
    if (!this.#child?.stdin.writable) throw httpError(503, "Copilot CLI is not running")
    this.#child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n")
  }

  async #request(method, params, ensure = true) {
    if (ensure) await this.#ensure()
    return new Promise((resolve, reject) => {
      const id = ++this.#nextId
      this.#pending.set(id, { resolve, reject })
      try {
        this.#write({ id, method, params })
      } catch (error) {
        this.#pending.delete(id)
        reject(error)
      }
    })
  }

  #onLine(line) {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (message.method) {
      if (message.id !== undefined) this.#onAgentRequest(message)
      else if (message.method === "session/update") this.#onUpdate(message.params)
      return
    }
    const waiter = this.#pending.get(message.id)
    if (!waiter) return
    this.#pending.delete(message.id)
    if (message.error) {
      waiter.reject(httpError(message.error.code === -32602 ? 400 : 502, message.error.message || "Copilot CLI error"))
    } else waiter.resolve(message.result)
  }

  #onAgentRequest(message) {
    if (message.method === "session/request_permission") {
      this.#askPermission(message)
      return
    }
    try {
      this.#write({ id: message.id, error: { code: -32601, message: "Method not supported" } })
    } catch {
      /* the process is gone */
    }
  }

  /* --------------------------------- permissions -------------------------------- */

  get permissionMode() {
    return this.#saved.permissionMode
  }

  setPermissionMode(mode) {
    if (!PERMISSION_MODES.includes(mode)) throw httpError(400, `Permission mode must be one of: ${PERMISSION_MODES.join(", ")}`)
    const saved = { ...this.#saved, permissionMode: mode }
    try {
      this.#writeState(saved)
    } catch (error) {
      throw httpError(500, `Could not save the Copilot permission mode: ${error.message}`)
    }
    this.#saved = saved
    for (const [id, entry] of [...this.#permissions]) {
      if (this.#autoOption(mode, entry.permission.kind, entry.permission.options)) {
        this.replyPermission(entry.permission.sessionID, id, "once")
      }
    }
    return mode
  }

  // Auto-approval only ever picks "allow once", so Copilot never stores a lasting rule.
  #autoOption(mode, kind, options) {
    const allowed = mode === "all" || AUTO_KINDS[mode]?.includes(kind)
    return allowed ? options.find((item) => item.kind === "allow_once") : undefined
  }

  #askPermission(message) {
    const params = message.params || {}
    const rec = this.#records.get(COPILOT_PREFIX + params.sessionId)
    const respond = (result) => {
      try {
        this.#write({ id: message.id, result })
      } catch {
        /* the process is gone */
      }
    }
    if (!rec) return respond({ outcome: { outcome: "cancelled" } })
    const call = params.toolCall || {}
    const input = call.rawInput || {}
    const resources = [input.command, input.path, input.filePath, input.url, input.pattern]
      .filter((value) => typeof value === "string" && value)
    const auto = this.#autoOption(this.#saved.permissionMode, call.kind, params.options || [])
    if (auto) return respond({ outcome: { outcome: "selected", optionId: auto.optionId } })
    const permission = {
      id: `perm_${crypto.randomUUID()}`,
      sessionID: rec.id,
      kind: call.kind,
      action: call.title || call.kind || "tool call",
      resources,
      message: "",
      options: params.options || [],
      location: { directory: rec.cwd },
    }
    this.#permissions.set(permission.id, {
      permission,
      resolve: (outcome) => respond({ outcome }),
    })
    this.emit("event", { type: "permission.asked", data: publicPermission(permission) })
  }

  pendingPermissions(sessionID) {
    return [...this.#permissions.values()]
      .map((entry) => entry.permission)
      .filter((permission) => !sessionID || permission.sessionID === sessionID)
      .map(publicPermission)
  }

  replyPermission(sessionID, id, decision) {
    const entry = this.#permissions.get(id)
    if (!entry || entry.permission.sessionID !== sessionID) throw httpError(404, "Permission request not found")
    const kinds =
      decision === "always"
        ? ["allow_always", "allow_once"]
        : decision === "once"
          ? ["allow_once", "allow_always"]
          : ["reject_once", "reject_always"]
    const option = kinds
      .map((kind) => entry.permission.options.find((item) => item.kind === kind))
      .find(Boolean)
    this.#permissions.delete(id)
    entry.resolve(option ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" })
    this.emit("event", { type: "permission.replied", data: { id, sessionID, decision } })
  }

  #cancelPermissions(sessionID) {
    for (const [id, entry] of this.#permissions) {
      if (entry.permission.sessionID !== sessionID) continue
      this.#permissions.delete(id)
      entry.resolve({ outcome: "cancelled" })
      this.emit("event", { type: "permission.replied", data: { id, sessionID, decision: "reject" } })
    }
  }

  /* ---------------------------------- records ---------------------------------- */

  #rec(acpId) {
    const id = COPILOT_PREFIX + acpId
    let rec = this.#records.get(id)
    if (!rec) {
      rec = {
        id,
        acpId,
        cwd: os.homedir(),
        remoteTitle: "",
        created: null,
        updated: Date.now(),
        busyAt: null,
        busy: false,
        live: false,
        loaded: false,
        loading: null,
        replaying: false,
        messages: [],
        current: null,
        model: null,
        tokens: null,
        lastKind: null,
        lastUserKey: null,
        seq: 0,
      }
      this.#records.set(id, rec)
    }
    return rec
  }

  #visible(rec) {
    return !this.#saved.hidden.includes(rec.id)
  }

  #title(rec) {
    return this.#saved.titles[rec.id] || rec.remoteTitle || ""
  }

  #toSession(rec) {
    const updated = rec.updated
    const archived = this.#saved.archived[rec.id]
    const session = {
      id: rec.id,
      projectID: "copilot",
      backend: "copilot",
      cost: 0,
      tokens: rec.tokens || undefined,
      time: {
        created: rec.created ?? updated,
        updated,
        busy: rec.busyAt ?? updated,
        idle: updated,
      },
      title: this.#title(rec),
      location: { directory: rec.cwd },
    }
    if (rec.model) session.model = { providerID: COPILOT_PROVIDER, id: rec.model }
    if (archived) session.time.archived = archived
    return session
  }

  async #require(id) {
    let rec = this.#records.get(id)
    if (!rec) {
      await this.#refreshList(true)
      rec = this.#records.get(id)
    }
    if (!rec || !this.#visible(rec)) throw httpError(404, "Session not found")
    return rec
  }

  #save() {
    try {
      this.#writeState(this.#saved)
    } catch {
      /* the state is a cache; losing it is not fatal */
    }
  }

  #writeState(saved) {
    fs.mkdirSync(path.dirname(this.#stateFile), { recursive: true, mode: 0o700 })
    const temp = `${this.#stateFile}.${process.pid}.tmp`
    fs.writeFileSync(temp, JSON.stringify(saved), { mode: 0o600 })
    fs.renameSync(temp, this.#stateFile)
  }

  /* ----------------------------------- status ----------------------------------- */

  // Reports whether Copilot can run without starting it. The process starts on first use.
  async status({ probe = false } = {}) {
    if (probe) {
      try {
        await this.#ensure()
      } catch {
        /* reported below */
      }
    } else if (!this.#child && !findCommand(this.#command)) {
      return { connected: false, error: `The ${this.#command} command was not found` }
    }
    return { connected: Boolean(this.#child && this.#ready), error: this.#error }
  }

  get connected() {
    return Boolean(this.#child)
  }

  close() {
    this.#closed = true
    this.#child?.kill()
  }

  /* ----------------------------------- sessions ---------------------------------- */

  async #refreshList(force = false) {
    if (!force && Date.now() - this.#listedAt < LIST_TTL) return
    if (this.#listing) return this.#listing
    this.#listing = (async () => {
      const sessions = []
      let cursor
      const cursors = new Set()
      do {
        const result = await this.#request("session/list", cursor ? { cursor } : {})
        sessions.push(...(result?.sessions || []))
        cursor = result?.nextCursor
        if (cursor && cursors.has(cursor)) throw new Error("Copilot session pagination did not advance")
        if (cursor) cursors.add(cursor)
      } while (cursor)
      for (const item of sessions) {
        const rec = this.#rec(item.sessionId)
        if (item.cwd) rec.cwd = item.cwd
        rec.remoteTitle = item.title || rec.remoteTitle
        const updated = Date.parse(item.updatedAt)
        if (Number.isFinite(updated) && !rec.busy) rec.updated = updated
        if (rec.created === null) rec.created = rec.updated
      }
      this.#listedAt = Date.now()
    })().finally(() => {
      this.#listing = null
    })
    return this.#listing
  }

  async listSessions(query = {}) {
    await this.#refreshList()
    const archived = query.archived === "true" ? true : query.archived === "false" ? false : null
    const search = String(query.search || "").toLowerCase()
    let list = [...this.#records.values()]
      .filter((rec) => this.#visible(rec))
      .filter((rec) => archived === null || Boolean(this.#saved.archived[rec.id]) === archived)
      .filter((rec) => !search || this.#title(rec).toLowerCase().includes(search) || rec.id.toLowerCase().includes(search))
      .map((rec) => this.#toSession(rec))
      .sort((a, b) => (b.time.busy || 0) - (a.time.busy || 0))
    const limit = Number(query.limit)
    if (Number.isInteger(limit) && limit > 0) list = list.slice(0, limit)
    return list
  }

  async getSession(id) {
    return this.#toSession(await this.#require(id))
  }

  activeSessions() {
    const active = {}
    for (const rec of this.#records.values()) if (rec.busy) active[rec.id] = { type: "busy" }
    return active
  }

  async createSession(body = {}) {
    const cwd = body.location?.directory || os.homedir()
    const result = await this.#request("session/new", { cwd, mcpServers: [] })
    this.#learnModels(result?.models)
    const rec = this.#rec(result.sessionId)
    rec.cwd = cwd
    rec.created = rec.updated = Date.now()
    rec.live = true
    rec.loaded = true
    rec.model = result?.models?.currentModelId || null
    const wanted = body.model
    if (wanted?.providerID === COPILOT_PROVIDER && wanted.id && wanted.id !== rec.model) {
      try {
        await this.#request("session/set_model", { sessionId: rec.acpId, modelId: wanted.id })
        rec.model = wanted.id
      } catch {
        /* keep the default model */
      }
    }
    this.emit("event", { type: "session.created", data: { sessionID: rec.id } })
    return this.#toSession(rec)
  }

  // ACP fixes the directory when a session starts, so a move starts a new session there.
  // The old session is deleted when it has no messages.
  async moveSession(id, body = {}) {
    const directory = body.directory
    if (typeof directory !== "string" || !path.isAbsolute(directory)) throw httpError(400, "Use an absolute path")
    const old = await this.#require(id)
    await this.#load(old)
    const created = await this.createSession({
      location: { directory },
      model: old.model ? { providerID: COPILOT_PROVIDER, id: old.model } : undefined,
    })
    if (!old.messages.length && !old.busy) await this.deleteSession(id)
    return created
  }

  async updateSession(id, body = {}) {
    const rec = await this.#require(id)
    if (typeof body.title === "string") {
      this.#saved.titles[id] = body.title
      this.emit("event", { type: "session.renamed", data: { sessionID: id } })
    }
    if (typeof body.archived === "boolean") {
      if (body.archived) this.#saved.archived[id] = Date.now()
      else delete this.#saved.archived[id]
      this.emit("event", { type: "copilot.sessions.updated", data: { sessionID: id } })
    }
    this.#save()
    return this.#toSession(rec)
  }

  // Removes the session folder in Copilot's session store, like the delete in Copilot's
  // own session picker. The ID stays hidden too, in case Copilot's index still lists it.
  async deleteSession(id) {
    const rec = await this.#require(id)
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(rec.acpId)) throw httpError(400, "Unexpected Copilot session ID")
    if (rec.busy) {
      await this.interrupt(id)
      await this.#waitIdle(rec)
    }
    if (rec.live) await this.#request("session/close", { sessionId: rec.acpId }).catch(() => {})
    rec.live = false
    rec.loaded = false
    const folder = path.join(this.#sessionDir, rec.acpId)
    if (path.dirname(folder) !== path.resolve(this.#sessionDir)) throw httpError(400, "Unexpected Copilot session ID")
    try {
      await fs.promises.rm(folder, { recursive: true, force: true })
    } catch (error) {
      throw httpError(500, `Could not delete the Copilot session files: ${error.message}`)
    }
    this.#records.delete(id)
    if (!this.#saved.hidden.includes(id)) this.#saved.hidden.push(id)
    delete this.#saved.archived[id]
    this.#save()
    this.emit("event", { type: "session.deleted", data: { sessionID: id } })
    return true
  }

  /* ----------------------------------- models ----------------------------------- */

  #learnModels(models) {
    const available = models?.availableModels
    if (!Array.isArray(available) || !available.length) return
    const seen = new Set()
    const list = []
    for (const item of available) {
      if (!item?.modelId || seen.has(item.modelId)) continue
      if (item._meta?.copilotEnablement && item._meta.copilotEnablement !== "enabled") continue
      seen.add(item.modelId)
      list.push({ id: item.modelId, name: item.name || item.modelId, description: item.description || "" })
    }
    const changed = JSON.stringify(list) !== JSON.stringify(this.#saved.models)
    this.#saved.models = list
    this.#save()
    if (changed) this.emit("event", { type: "model.updated", data: {} })
  }

  // ACP has no model list call. The list comes with every new or loaded session and is
  // cached, so asking for it never creates a session of its own.
  async models() {
    return (this.#saved.models || []).map((model) => ({
      id: model.id,
      providerID: COPILOT_PROVIDER,
      name: model.name,
      description: model.description,
      type: "chat",
      enabled: true,
      limit: { context: this.#contextSize },
      variants: [],
    }))
  }

  async setModel(id, body = {}) {
    const rec = await this.#require(id)
    const model = body.model
    if (!model || model.providerID !== COPILOT_PROVIDER || !model.id) {
      throw httpError(400, "Pick a Copilot CLI model for this session")
    }
    await this.#load(rec)
    await this.#request("session/set_model", { sessionId: rec.acpId, modelId: model.id })
    rec.model = model.id
    this.emit("event", { type: "session.model.selected", data: { sessionID: id } })
    return { model: { providerID: COPILOT_PROVIDER, id: model.id } }
  }

  /* ---------------------------------- messages ---------------------------------- */

  #nextTime(rec) {
    rec.seq += 1
    return rec.replaying ? rec.seq : Date.now()
  }

  #newAssistant(rec) {
    const message = {
      id: `msg_cop_${crypto.randomUUID()}`,
      type: "assistant",
      agent: "copilot",
      time: { created: this.#nextTime(rec) },
      content: [],
    }
    if (rec.model) message.model = { providerID: COPILOT_PROVIDER, id: rec.model }
    rec.messages.push(message)
    rec.current = message
    return message
  }

  #assistant(rec) {
    return rec.current || this.#newAssistant(rec)
  }

  #closeReasoning(message) {
    for (const part of message.content) {
      if (part.type === "reasoning" && !part.time.completed) part.time.completed = Date.now()
    }
  }

  #emit(rec, type, message) {
    if (rec.replaying) return
    this.emit("event", { type, data: { sessionID: rec.id, assistantMessageID: message.id } })
  }

  #appendText(rec, kind, text) {
    if (!text) return
    const message = this.#assistant(rec)
    if (!message.time.firstToken) message.time.firstToken = Date.now()
    const last = message.content[message.content.length - 1]
    if (last?.type === kind) {
      last.text += text
    } else {
      if (kind !== "reasoning") this.#closeReasoning(message)
      message.content.push(
        kind === "reasoning"
          ? { type: "reasoning", text, time: { created: Date.now() } }
          : { type: "text", text },
      )
    }
    this.#emit(rec, kind === "reasoning" ? "session.reasoning.delta" : "session.text.delta", message)
  }

  #onUpdate(params) {
    const rec = this.#records.get(COPILOT_PREFIX + params?.sessionId)
    const update = params?.update
    if (!rec || !update) return
    // A chunk after the turn ended, for example after a cancel, belongs to no reply.
    const late = !rec.busy && !rec.replaying
    if (late && /^(agent_|tool_call)/.test(update.sessionUpdate || "")) return
    switch (update.sessionUpdate) {
      case "user_message_chunk": {
        if (!rec.replaying) return
        const text = update.content?.type === "text" ? update.content.text : ""
        const key = update.messageId || null
        const last = rec.messages[rec.messages.length - 1]
        if (last?.type === "user" && rec.lastKind === "user" && (!key || key === rec.lastUserKey)) {
          last.text += text
        } else {
          rec.messages.push({ id: `msg_cop_${crypto.randomUUID()}`, type: "user", text, time: { created: this.#nextTime(rec) } })
        }
        rec.lastUserKey = key
        rec.lastKind = "user"
        rec.current = null
        return
      }
      case "agent_message_chunk":
        rec.lastKind = "agent"
        this.#appendText(rec, "text", update.content?.type === "text" ? update.content.text : "")
        return
      case "agent_thought_chunk":
        rec.lastKind = "agent"
        this.#appendText(rec, "reasoning", update.content?.type === "text" ? update.content.text : "")
        return
      case "tool_call":
        rec.lastKind = "agent"
        this.#toolCall(rec, update)
        return
      case "tool_call_update":
        rec.lastKind = "agent"
        this.#toolUpdate(rec, update)
        return
      case "session_info_update":
        if (typeof update.title === "string" && update.title) {
          rec.remoteTitle = update.title
          if (!rec.replaying && !this.#saved.titles[rec.id]) {
            this.emit("event", { type: "session.renamed", data: { sessionID: rec.id } })
          }
        }
        return
      case "usage_update":
        if (Number.isFinite(update.size) && update.size > 0) this.#contextSize = update.size
        if (Number.isFinite(update.used)) rec.contextUsed = update.used
        return
      case "current_model_update":
        if (update.modelId) rec.model = update.modelId
        return
      default:
    }
  }

  #toolCall(rec, update) {
    const message = this.#assistant(rec)
    this.#closeReasoning(message)
    const existing = message.content.find((part) => part.type === "tool" && part.id === update.toolCallId)
    if (existing) return this.#toolUpdate(rec, update)
    const status = toolStatus(update.status)
    const files = toolDiffs(update.content)
    message.content.push({
      type: "tool",
      id: update.toolCallId,
      name: toolName(update),
      title: update.title,
      state: {
        status,
        input: update.rawInput && typeof update.rawInput === "object" ? update.rawInput : { description: update.title },
        content: [],
        ...(files.length ? { metadata: { files } } : {}),
      },
      time: { ran: Date.now() },
    })
    this.#emit(rec, "session.tool.started", message)
  }

  #toolUpdate(rec, update) {
    const message = rec.current
    const part = message?.content.find((item) => item.type === "tool" && item.id === update.toolCallId)
    if (!part) {
      if (update.title || update.kind) this.#toolCall(rec, { ...update, status: update.status || "in_progress" })
      return
    }
    if (update.status) part.state.status = toolStatus(update.status)
    if (update.rawInput && typeof update.rawInput === "object") part.state.input = update.rawInput
    if (update.title) part.title = update.title
    if (update.content?.length) {
      const files = toolDiffs(update.content)
      if (files.length) part.state.metadata = { ...part.state.metadata, files }
      const text = contentText(update.content)
      part.state.content = text ? [{ type: "text", text }] : part.state.content
    }
    if (part.state.status !== "running" && !part.time.completed) part.time.completed = Date.now()
    if (part.state.status === "error" && !part.state.error) {
      part.state.error = part.state.content?.[0]?.text || "The tool call failed"
    }
    this.#emit(rec, "session.tool.updated", message)
  }

  async #load(rec) {
    if (rec.loaded) return
    if (rec.loading) return rec.loading
    rec.loading = (async () => {
      rec.messages = []
      rec.current = null
      rec.lastKind = null
      rec.seq = 0
      rec.replaying = true
      try {
        const result = await this.#request("session/load", { sessionId: rec.acpId, cwd: rec.cwd, mcpServers: [] })
        this.#learnModels(result?.models)
        if (result?.models?.currentModelId) rec.model = result.models.currentModelId
        rec.live = true
        rec.loaded = true
      } catch (error) {
        throw httpError(error.status === 400 ? 404 : error.status || 502, `Cannot open the Copilot session: ${error.message}`)
      } finally {
        rec.replaying = false
        rec.current = null
        this.#normalizeTimes(rec)
      }
    })().finally(() => {
      rec.loading = null
    })
    return rec.loading
  }

  #normalizeTimes(rec) {
    const end = rec.updated
    const count = rec.messages.length
    rec.messages.forEach((message, index) => {
      message.time.created = end - (count - index) * 1000
      if (message.type === "assistant") {
        message.time.firstToken = message.time.created
        message.time.completed = message.time.created + 500
        this.#closeReasoning(message)
        for (const part of message.content) {
          if (part.type === "reasoning") part.time = { created: message.time.created, completed: message.time.created + 100 }
          if (part.type === "tool") {
            part.time = { ran: message.time.created, completed: message.time.created + 100 }
            if (part.state.status === "running") part.state.status = "completed"
          }
        }
      }
    })
  }

  async listMessages(id, query = {}) {
    const rec = await this.#require(id)
    await this.#load(rec)
    let list = query.type ? rec.messages.filter((message) => message.type === query.type) : [...rec.messages]
    list = list.reverse()
    if (query.order === "asc") list.reverse()
    const limit = Math.max(1, Math.min(Number(query.limit) || 200, 500))
    const offset = query.cursor ? Number(String(query.cursor).split(":")[1]) || 0 : 0
    const page = list.slice(offset, offset + limit)
    const next = offset + limit < list.length ? `desc:${offset + limit}` : null
    return { data: page, cursor: { next } }
  }

  async getMessage(id, messageID) {
    const rec = await this.#require(id)
    await this.#load(rec)
    const message = rec.messages.find((item) => item.id === messageID)
    if (!message) throw httpError(404, "Message not found")
    return message
  }

  /* ----------------------------------- prompts ---------------------------------- */

  async prompt(id, body = {}) {
    const rec = await this.#require(id)
    if (rec.busy) throw httpError(409, "The session is busy. Wait for the reply to finish.")
    const text = typeof body.text === "string" ? body.text : ""
    const files = Array.isArray(body.files) ? body.files.filter((file) => typeof file?.uri === "string") : []
    if (!text.trim() && !files.length) throw httpError(400, "The prompt is empty")
    if (body.delivery === "queue") throw httpError(400, "Copilot CLI sessions cannot queue prompts")
    await this.#load(rec)
    const user = {
      id: `msg_cop_${crypto.randomUUID()}`,
      type: "user",
      text,
      time: { created: Date.now() },
    }
    rec.messages.push(user)
    rec.lastKind = "user"
    rec.current = null
    rec.busy = true
    rec.busyAt = rec.updated = Date.now()
    const turn = (rec.turn = (rec.turn || 0) + 1)
    const assistant = this.#newAssistant(rec)
    this.emit("event", { type: "session.execution.started", data: { sessionID: rec.id } })
    const prompt = [{ type: "text", text }]
    for (const file of files) prompt.push(promptFile(file))
    this.#request("session/prompt", { sessionId: rec.acpId, prompt }).then(
      (result) => {
        if (rec.turn !== turn || !rec.busy) return
        // The usage of a turn adds up every model call, so it would overstate the context.
        // The context size from usage_update is what the meter should show.
        const usage = result?.usage
        const output = usage?.outputTokens || 0
        const reasoning = usage?.thoughtTokens || 0
        const context = rec.contextUsed || usage?.inputTokens || 0
        assistant.tokens = {
          input: Math.max(0, context - output - reasoning),
          output,
          reasoning,
          cache: { read: 0, write: 0 },
        }
        this.#finishTurn(rec, result?.stopReason === "cancelled" ? "interrupted" : "succeeded", result?.stopReason)
      },
      (error) => {
        if (rec.turn !== turn || !rec.busy) return
        this.#finishTurn(rec, "failed", undefined, error.message)
      },
    )
    return { id: user.id }
  }

  #finishTurn(rec, outcome, stopReason, error) {
    const message = rec.current || (error ? this.#newAssistant(rec) : null)
    if (message) {
      this.#closeReasoning(message)
      message.time.completed = Date.now()
      // The page hides "stop" like OpenCode does and shows any other reason.
      message.finish = !stopReason || stopReason === "end_turn" ? (outcome === "succeeded" ? "stop" : outcome) : stopReason
      // The page shows no message-level error, so the error goes into the reply text.
      if (error) {
        message.error = { message: error }
        message.content.push({ type: "text", text: `**Copilot CLI error:** ${error}` })
      }
      for (const part of message.content) {
        if (part.type === "tool" && part.state.status === "running") {
          part.state.status = outcome === "succeeded" ? "completed" : "error"
          part.time.completed = Date.now()
        }
      }
    }
    rec.busy = false
    rec.current = null
    rec.updated = Date.now()
    rec.outcome = outcome
    this.#cancelPermissions(rec.id)
    const type =
      outcome === "interrupted" ? "session.execution.interrupted" : outcome === "succeeded" ? "session.execution.succeeded" : "session.execution.failed"
    this.emit("event", { type, data: { sessionID: rec.id } })
  }

  async #waitIdle(rec, ms = 5000) {
    const deadline = Date.now() + ms
    while (rec.busy && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50))
  }

  async interrupt(id) {
    const rec = await this.#require(id)
    if (!rec.busy) return true
    try {
      this.#write({ method: "session/cancel", params: { sessionId: rec.acpId } })
    } catch {
      /* the process is gone, so the turn already ended */
    }
    this.#cancelPermissions(id)
    return true
  }

  /* ------------------------------------ routes ----------------------------------- */

  // Handles one request for a Copilot session. It returns { status, json }.
  async route({ method, pathname, query = {}, body = {} }) {
    const match = /^\/api\/session\/(cop_[^/]+)(\/.*)?$/.exec(pathname)
    if (!match) return null
    const id = match[1]
    const rest = match[2] || ""
    const data = (value) => ({ status: 200, json: { data: value } })
    const unsupported = (what) => {
      throw httpError(400, `${what} is not available for Copilot CLI sessions`)
    }
    if (rest === "") {
      if (method === "GET") return data(await this.getSession(id))
      if (method === "PATCH") return data(await this.updateSession(id, body))
      if (method === "DELETE") return data(await this.deleteSession(id))
    }
    if (rest === "/move" && method === "POST") return data(await this.moveSession(id, body))
    if (rest === "/message" && method === "GET") return { status: 200, json: await this.listMessages(id, query) }
    const message = /^\/message\/([^/]+)$/.exec(rest)
    if (message && method === "GET") return data(await this.getMessage(id, decodeURIComponent(message[1])))
    if (rest === "/prompt" && method === "POST") return data(await this.prompt(id, body))
    if (rest === "/interrupt" && method === "POST") return data(await this.interrupt(id))
    if (rest === "/model" && method === "POST") return data(await this.setModel(id, body))
    if (rest === "/permission" && method === "GET") return data(this.pendingPermissions(id))
    const reply = /^\/permission\/([^/]+)\/reply$/.exec(rest)
    if (reply && method === "POST") {
      this.replyPermission(id, decodeURIComponent(reply[1]), body.decision)
      return data(true)
    }
    if (method === "GET") {
      await this.#require(id)
      return data([])
    }
    if (rest === "/agent") return unsupported("Agents")
    if (rest === "/fork") return unsupported("Forking")
    if (rest === "/compact") return unsupported("Compacting")
    if (rest === "/command") return unsupported("Slash commands")
    if (rest.startsWith("/revert")) return unsupported("Undo")
    return unsupported("This action")
  }
}

function findCommand(command) {
  const dirs = command.includes(path.sep) ? [""] : (process.env.PATH || "").split(path.delimiter)
  return dirs.some((dir) => {
    try {
      fs.accessSync(path.join(dir, command), fs.constants.X_OK)
      return true
    } catch {
      return false
    }
  })
}

function promptFile(file) {
  const name = file.name || file.uri.split("/").pop() || "file"
  const data = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(file.uri)
  if (!data) return { type: "resource_link", uri: file.uri, name }
  const mimeType = data[1] || "application/octet-stream"
  const blob = data[2] ? data[3] : Buffer.from(decodeURIComponent(data[3])).toString("base64")
  if (mimeType.startsWith("image/")) return { type: "image", mimeType, data: blob }
  return { type: "resource", resource: { uri: `attachment:///${encodeURIComponent(name)}`, mimeType, blob } }
}

function toolStatus(status) {
  if (status === "completed") return "completed"
  if (status === "failed") return "error"
  return "running"
}

function publicPermission(permission) {
  const { options, kind, ...rest } = permission
  return rest
}

export function createCopilotBackend(options) {
  if (process.env.OPENCODE_WEB_COPILOT === "off") return null
  return new CopilotBackend(options)
}
