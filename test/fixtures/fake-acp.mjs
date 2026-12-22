#!/usr/bin/env node
// A small Agent Client Protocol server for the Copilot backend tests.
// FAKE_ACP_STORE keeps sessions between runs, so a restart can replay history.
import fs from "node:fs"
import readline from "node:readline"

const store = process.env.FAKE_ACP_STORE
let sessions = {}
try {
  sessions = JSON.parse(fs.readFileSync(store, "utf8"))
} catch {
  sessions = {}
}
const save = () => store && fs.writeFileSync(store, JSON.stringify(sessions))
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n")
const update = (sessionId, body) => write({ method: "session/update", params: { sessionId, update: body } })
const models = {
  currentModelId: "fast-1",
  availableModels: [
    { modelId: "fast-1", name: "Fast One", _meta: { copilotEnablement: "enabled" } },
    { modelId: "fast-1", name: "Fast One" },
    { modelId: "deep-2", name: "Deep Two", _meta: { copilotEnablement: "enabled" } },
    { modelId: "blocked-3", name: "Blocked", _meta: { copilotEnablement: "disabled" } },
  ],
}
const cancels = new Map()
const permissionWaiters = new Map()
let counter = 0
let requestId = 1000

async function prompt(id, params) {
  const session = sessions[params.sessionId]
  const text = params.prompt.map((part) => part.text || `[${part.type}]`).join(" ")
  session.history.push({ role: "user", text })
  session.updatedAt = new Date().toISOString()
  if (!session.title) {
    session.title = text.slice(0, 40)
    update(params.sessionId, { sessionUpdate: "session_info_update", title: session.title })
  }
  if (text.includes("crash")) process.exit(3)
  if (text.includes("fail")) return write({ id, error: { code: -32000, message: "Not logged in" } })
  if (text.includes("slow")) {
    update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "working" } })
    await new Promise((resolve) => cancels.set(params.sessionId, resolve))
    save()
    write({ id, result: { stopReason: "cancelled" } })
    setTimeout(() => update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "LATE" } }), 20)
    return
  }
  update(params.sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking it over" } })
  if (text.includes("edit diff")) {
    update(params.sessionId, {
      sessionUpdate: "tool_call", toolCallId: "edit-1", title: "Edit file", kind: "edit",
      status: "in_progress", rawInput: { path: "/outside/file.txt" },
    })
    update(params.sessionId, {
      sessionUpdate: "tool_call_update", toolCallId: "edit-1", status: "completed",
      content: [{ type: "diff", path: "/outside/file.txt", oldText: "old", newText: "new" }],
    })
  }
  update(params.sessionId, {
    sessionUpdate: "tool_call", toolCallId: "tool-1", title: "Run echo hi", kind: "execute",
    status: "pending", rawInput: { command: "echo hi" },
  })
  if (text.includes("permission")) {
    const permissionId = ++requestId
    write({
      id: permissionId,
      method: "session/request_permission",
      params: {
        sessionId: params.sessionId,
        toolCall: { toolCallId: "tool-1", title: "Run echo hi", rawInput: { command: "echo hi" } },
        options: [
          { optionId: "yes", name: "Allow", kind: "allow_once" },
          { optionId: "always", name: "Always", kind: "allow_always" },
          { optionId: "no", name: "Reject", kind: "reject_once" },
        ],
      },
    })
    const outcome = await new Promise((resolve) => permissionWaiters.set(permissionId, resolve))
    session.lastOutcome = outcome
    if (outcome.outcome !== "selected" || outcome.optionId === "no") {
      update(params.sessionId, { sessionUpdate: "tool_call_update", toolCallId: "tool-1", status: "failed", content: [{ type: "content", content: { type: "text", text: "denied" } }] })
      session.history.push({ role: "agent", text: "denied", tool: { id: "tool-1", status: "failed" } })
      save()
      return write({ id, result: { stopReason: "end_turn" } })
    }
  }
  update(params.sessionId, {
    sessionUpdate: "tool_call_update", toolCallId: "tool-1", status: "completed",
    content: [{ type: "content", content: { type: "text", text: "hi\n" } }],
  })
  update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done" } })
  update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "." } })
  update(params.sessionId, { sessionUpdate: "usage_update", used: 5000, size: 128000 })
  session.history.push({ role: "agent", text: "Done.", tool: { id: "tool-1", status: "completed" } })
  save()
  write({ id, result: { stopReason: "end_turn", usage: { inputTokens: 100, outputTokens: 7, thoughtTokens: 3, cachedReadTokens: 40, cachedWriteTokens: 2 } } })
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line)
  const { id, method, params } = message
  if (!method) {
    const waiter = permissionWaiters.get(id)
    if (waiter) {
      permissionWaiters.delete(id)
      waiter(message.result?.outcome || { outcome: "cancelled" })
    }
    return
  }
  if (method === "initialize") return write({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
  if (method === "session/new") {
    const sessionId = `fake-${process.pid}-${++counter}`
    sessions[sessionId] = { cwd: params.cwd, title: "", updatedAt: new Date().toISOString(), history: [], model: models.currentModelId }
    save()
    return write({ id, result: { sessionId, models } })
  }
  if (method === "session/list") {
    const list = Object.entries(sessions)
      .filter(([, session]) => session.history.length)
      .map(([sessionId, session]) => ({ sessionId, cwd: session.cwd, title: session.title, updatedAt: session.updatedAt }))
    const size = Number(process.env.FAKE_ACP_PAGE_SIZE)
    if (size > 0) {
      const offset = Number(params.cursor || 0)
      return write({ id, result: { sessions: list.slice(offset, offset + size), nextCursor: offset + size < list.length ? String(offset + size) : null } })
    }
    return write({ id, result: { sessions: list } })
  }
  if (method === "session/load") {
    const session = sessions[params.sessionId]
    if (!session) return write({ id, error: { code: -32602, message: "unknown session" } })
    for (const entry of session.history) {
      if (entry.role === "user") update(params.sessionId, { sessionUpdate: "user_message_chunk", content: { type: "text", text: entry.text } })
      else {
        if (entry.tool) {
          update(params.sessionId, { sessionUpdate: "tool_call", toolCallId: entry.tool.id, title: "Run echo hi", kind: "execute", status: "completed", rawInput: { command: "echo hi" } })
        }
        update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: entry.text } })
      }
    }
    return write({ id, result: { models: { ...models, currentModelId: session.model } } })
  }
  if (method === "session/prompt") return void prompt(id, params)
  if (method === "session/set_model") {
    sessions[params.sessionId].model = params.modelId
    save()
    return write({ id, result: {} })
  }
  if (method === "session/close") return write({ id, result: {} })
  if (method === "session/cancel") return cancels.get(params.sessionId)?.()
  write({ id, error: { code: -32601, message: `unknown method ${method}` } })
})
