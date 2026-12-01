import {
  addRecentDir,
  ago,
  compareModels,
  contextMeter,
  effortLabel,
  effortOptions,
  escapeHtml as esc,
  fmtNum,
  formatDuration,
  fullStamp,
  imageTag,
  isOlderThanWeek,
  markdown,
  mediaUrl,
  promptPayload,
  promptTime,
  runBlockedReason,
  selectableModels,
  snippet,
  sortByPrompted,
  stamp,
  titleCase,
} from "/lib.js"

const $ = (selector) => document.querySelector(selector)

const state = {
  sessions: [],
  currentId: localStorage.getItem("ocweb.session") || null,
  messages: [],
  models: new Map(),
  modelList: [],
  limits: null,
  questions: new Set(),
  active: new Set(),
  busy: false,
  permissions: [],
  forms: [],
  formAnswers: {},
  formCustom: {},
  formKey: null,
  attachments: [],
  edit: null,
  editRunning: false,
  mentions: [],
  commands: [],
  skills: [],
  skillLoadToken: 0,
  skillMentions: [],
  prompt: { mode: null, items: [], index: 0, token: null },
  promptTimer: null,
  promptToken: 0,
  expanded: new Set(),
  closed: new Set(),
  pending: new Map(),
  selectToken: 0,
  loadToken: 0,
  reloadTimer: null,
  sessionsTimer: null,
  searchTimer: null,
  searchToken: 0,
  query: "",
  searchResults: null,
  recentDirs: [],
  lastModel: null,
  collapsedSessions: new Set(),
  olderOpen: false,
  connected: false,
  stick: true,
  agents: [],
  olderCursor: null,
  loadingOlder: false,
  mcp: [],
  todosOpen: true,
}

/* --------------------------------- helpers --------------------------------- */

function modelName(model) {
  if (!model) return ""
  const key = `${model.providerID}/${model.id}`
  return state.models.get(key) || key
}

function currentModel() {
  const session = state.sessions.find((item) => item.id === state.currentId)
  if (session?.model) return session.model
  const last = [...state.messages].reverse().find((message) => message.type === "assistant" && message.model)
  return last?.model || null
}

function modelEntry(model) {
  if (!model) return null
  return (
    state.modelList.find((item) => item.providerID === model.providerID && item.id === model.id) || null
  )
}

function modelVariants(model) {
  return modelEntry(model)?.variants || []
}

function nodeFrom(html) {
  const template = document.createElement("template")
  template.innerHTML = String(html).trim()
  return template.content.firstElementChild
}

async function api(path, options = {}) {
  const headers = { ...(options.body ? { "content-type": "application/json" } : {}), ...(options.headers || {}) }
  const response = await fetch(path, { ...options, headers })
  if (!response.ok) {
    const body = await response.text().catch(() => "")
    throw new Error(`${response.status} ${response.statusText}${body ? `: ${body.slice(0, 240)}` : ""}`)
  }
  const type = response.headers.get("content-type") || ""
  if (type.includes("application/json")) return response.json()
  return response.text()
}

let toastTimer
function toast(message, kind = "") {
  const el = $("#toast")
  el.textContent = message
  el.className = `toast ${kind}`
  el.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (el.hidden = true), 4000)
}

/* -------------------------------- rendering -------------------------------- */

function messageById(id) {
  return state.messages.find((message) => message.id === id)
}

function attachmentHtml(file) {
  const mime = file.mime || ""
  const src = file.data ? `data:${mime};base64,${file.data}` : mediaUrl(file.uri)
  if (mime.startsWith("image/") && src) return imageTag(src, file.name || "")
  return `<span class="file-chip">${esc(file.name || file.uri || "file")}</span>`
}

function renderEditForm(draft) {
  const reason = runBlockedReason(draft?.text, state.busy, Boolean(draft?.files?.length))
  const title = reason || "Reset the history to this point and run the prompt"
  return `<div class="msg-edit-form">
    <textarea class="msg-edit-text" data-edit-text rows="3" spellcheck="false"
      aria-label="Prompt text">${esc(draft?.text || "")}</textarea>
    <div class="msg-edit-actions">
      <button class="msg-edit-run" data-edit-run ${reason ? "disabled" : ""}
        title="${esc(title)}">run</button>
      <button class="msg-edit-cancel" data-edit-cancel>cancel</button>
      <span class="msg-edit-hint">ctrl+enter run · esc cancel</span>
    </div>
  </div>`
}

function renderUser(message) {
  const editing = state.edit?.messageID === message.id
  const files = (message.files || []).map(attachmentHtml).join("")
  const edit = editing
    ? ""
    : `<button class="msg-edit" data-edit="${esc(message.id)}"
      title="Edit and run this prompt again">edit</button>
      <button class="msg-edit" data-fork="${esc(message.id)}"
      title="Fork a new session from the history before this prompt">fork</button>`
  const body = editing
    ? renderEditForm(state.edit)
    : message.text
      ? `<div class="msg-text">${esc(message.text)}</div>`
      : ""
  const time = stamp(message.time?.created)
  return `<article class="msg user${editing ? " editing" : ""}" data-id="${esc(message.id)}">
    <div class="msg-head">${edit}
      <span class="role user">you</span><span class="stamp">${time}</span>
    </div>
    ${body}
    ${files ? `<div class="msg-files">${files}</div>` : ""}
  </article>`
}

function errorText(error) {
  if (!error) return "unknown error"
  if (typeof error === "string") return error
  return error.message || error.name || JSON.stringify(error, null, 2)
}

function contentHtml(content) {
  return (content || [])
    .map((item) => {
      if (!item) return ""
      if (item.type === "text") return `<pre>${esc(item.text)}</pre>`
      if (item.type === "file") {
        const src = mediaUrl(item.uri)
        if ((item.mime || "").startsWith("image/") && src) return imageTag(src, item.name || "")
        return `<span class="file-chip">${esc(item.name || item.uri || "file")}</span>`
      }
      return `<pre>${esc(JSON.stringify(item, null, 2))}</pre>`
    })
    .join("")
}

function toolSummary(part) {
  const input = part.state?.input
  if (!input || typeof input !== "object") return ""
  const pick =
    input.command ??
    input.filePath ??
    input.path ??
    input.pattern ??
    input.query ??
    input.url ??
    input.description ??
    input.name
  if (!pick) return ""
  return String(pick).replace(/\s+/g, " ").slice(0, 160)
}

function renderTool(message, part) {
  const status = part.state?.status || "running"
  const key = `${message.id}:${part.id}`
  const auto = status === "running" || status === "streaming" || status === "error"
  const open = state.expanded.has(key) || (auto && !state.closed.has(key))
  const summary = toolSummary(part)
  const input = part.state?.input
  const started = part.time?.ran || part.time?.created
  const duration =
    part.time?.completed && started ? `${((part.time.completed - started) / 1000).toFixed(1)}s` : ""
  const label = status === "completed" ? "ok" : status === "error" ? "failed" : status
  const inputBlock =
    summary || !input || typeof input !== "object"
      ? ""
      : `<div class="tool-input">${esc(JSON.stringify(input, null, 2))}</div>`
  const body = open
    ? `<div class="tool-body">
      ${inputBlock}
      ${
        status === "error"
          ? `<pre class="err">${esc(errorText(part.state?.error))}</pre>${contentHtml(part.state?.content)}`
          : contentHtml(part.state?.content)
      }
    </div>`
    : ""
  return `<div class="tool ${open ? "" : "collapsed"}" data-status="${esc(status)}">
    <div class="tool-head" data-tool="${esc(key)}" data-msg="${esc(message.id)}">
      <span class="tool-arrow">${open ? "▾" : "▸"}</span>
      <span class="tool-name">${esc(part.name)}</span>
      <span class="tool-summary">${esc(summary)}</span>
      <span class="tool-status">${esc(label)}${duration ? ` ${esc(duration)}` : ""}</span>
    </div>
    ${body}
  </div>`
}

function renderPart(message, part, index) {
  if (!part || !part.type) return ""
  if (part.type === "text") return `<div class="md">${markdown(part.text)}</div>`
  if (part.type === "reasoning") {
    const key = `${message.id}:r:${index}`
    const open = state.expanded.has(key)
    const live = !part.time?.completed
    return `<div class="reasoning ${open ? "open" : ""} ${live ? "live" : ""}">
      <button class="reason-toggle ${live ? "live" : ""}" data-reason="${esc(key)}">${open ? "▾" : "▸"} thinking${
        live ? " …" : ""
      }</button>
      ${open ? `<div class="reason-body">${esc(part.text)}</div>` : ""}
    </div>`
  }
  if (part.type === "tool") return renderTool(message, part)
  return ""
}

function isLastOfTurn(message) {
  const index = state.messages.findIndex((item) => item.id === message.id)
  for (let i = index + 1; i < state.messages.length; i += 1) {
    const next = state.messages[i]
    if (next.type === "idle") continue
    return next.type !== "assistant"
  }
  return true
}

function turnStats(message) {
  const index = state.messages.findIndex((item) => item.id === message.id)
  if (index === -1) return null
  let start = -1
  for (let i = index - 1; i >= 0; i -= 1) {
    const item = state.messages[i]
    if (item.type === "idle") break
    if (item.type === "user" || item.type === "synthetic") start = i
  }
  const startMessage = start >= 0 ? state.messages[start] : message
  const from = start >= 0 ? start : index
  let tokens = 0
  let time = 0
  let complete = true
  for (let i = from; i <= index; i += 1) {
    const item = state.messages[i]
    if (item.type !== "assistant") continue
    if (item.time?.streamed === undefined) {
      complete = false
      break
    }
    time += Math.max(0, item.time.streamed - (item.time.firstToken ?? item.time.created))
    tokens += (item.tokens?.output ?? 0) + (item.tokens?.reasoning ?? 0)
  }
  const tps = complete && time > 0 && tokens > 0 ? tokens / (time / 1000) : null
  const duration = message.time?.completed
    ? Math.max(0, message.time.completed - (startMessage.time?.created ?? message.time.created))
    : 0
  return { duration, tps }
}

function replyFooter(message) {
  const completed = message.time?.completed
  if (!completed) return ""
  const stats = turnStats(message)
  const parts = [`<span class="reply-agent">${esc(titleCase(message.agent || "assistant"))}</span>`]
  const model = modelName(message.model)
  if (model) parts.push(`<span>${esc(model)}</span>`)
  if (stats) parts.push(`<span>${esc(formatDuration(stats.duration))}</span>`)
  if (stats?.tps) parts.push(`<span>${stats.tps.toFixed(1)} tok/s</span>`)
  parts.push(`<span>${esc(fullStamp(completed))}</span>`)
  return `<div class="reply-meta">${parts.join(`<span class="sep">·</span>`)}</div>`
}

function renderAssistant(message, previous) {
  const parts = (message.content || []).map((part, index) => renderPart(message, part, index)).join("")
  const model = message.model ? `${message.model.providerID}/${message.model.id}` : ""
  const sameAgent = previous?.type === "assistant" && previous.agent === message.agent && previous.model?.id === message.model?.id
  const meta = []
  if (model) meta.push(`<span class="muted small">${esc(model)}</span>`)
  if (message.finish && message.finish !== "stop" && message.finish !== "tool-calls") {
    meta.push(`<span class="muted small">${esc(message.finish)}</span>`)
  }
  const head = sameAgent
    ? ""
    : `<div class="msg-head">
      <span class="role assistant">${esc(message.agent || "assistant")}</span>
      ${meta.join("")}
      <span class="stamp">${stamp(message.time?.created)}</span>
    </div>`
  const footer = isLastOfTurn(message) ? replyFooter(message) : ""
  return `<article class="msg assistant ${sameAgent ? "cont" : ""}" data-id="${esc(message.id)}">
    ${head}
    <div class="msg-body">${parts || `<span class="muted">…</span>`}</div>
    ${footer}
  </article>`
}

function renderShell(message) {
  return `<article class="msg" data-id="${esc(message.id)}">
    <div class="msg-head"><span class="role shell">shell</span><span class="stamp">${stamp(
      message.time?.created,
    )}</span></div>
    <div class="shell-command">$ ${esc(message.command)}</div>
    ${message.output?.output ? `<pre>${esc(message.output.output)}</pre>` : ""}
  </article>`
}

function renderNotice(message) {
  const text = message.text || message.description || message.summary || ""
  const type = message.type
  if (type === "idle") return ""
  if (type === "skill") {
    return `<article class="msg" data-id="${esc(message.id)}"><div class="notice"><span class="notice-type">skill</span> ${esc(
      message.name || message.skill || "",
    )}</div></article>`
  }
  if (type === "compaction") {
    return `<article class="msg" data-id="${esc(message.id)}"><div class="notice"><span class="notice-type">compaction</span> ${
      message.status || ""
    }</div></article>`
  }
  const label = message.description || text.replace(/\s+/g, " ").slice(0, 90)
  if (text.length > 280) {
    return `<article class="msg" data-id="${esc(message.id)}"><details class="notice-fold">
      <summary><span class="notice-type">${esc(type)}</span> <span class="muted">${esc(label.slice(0, 120))}…</span></summary>
      <pre>${esc(text)}</pre>
    </details></article>`
  }
  return `<article class="msg" data-id="${esc(message.id)}"><div class="notice"><span class="notice-type">${esc(
    type,
  )}</span> ${esc(text)}</div></article>`
}

function renderMessage(message, previous) {
  if (!message || !message.id) return ""
  if (message.type === "user") return renderUser(message)
  if (message.type === "assistant") return renderAssistant(message, previous)
  if (message.type === "shell") return renderShell(message)
  return renderNotice(message)
}

function emptyState() {
  return `<div class="empty">
    <b>opencode</b> web client<br />
    select a session on the left, or press <b>+ new session</b>
  </div>`
}

function isStuck() {
  const el = $("#timeline")
  return el.scrollHeight - el.scrollTop - el.clientHeight < 120
}

function scrollBottom() {
  const el = $("#timeline")
  el.scrollTop = el.scrollHeight
}

function renderDraft() {
  const draft = state.edit
  if (!draft || messageById(draft.messageID)) return ""
  const files = (draft.files || []).map(attachmentHtml).join("")
  return `<article class="msg user editing" data-id="${esc(draft.messageID)}">
    <div class="msg-head">
      <span class="role user">you</span><span class="stamp">history reset</span>
    </div>
    ${renderEditForm(draft)}
    ${files ? `<div class="msg-files">${files}</div>` : ""}
  </article>`
}

function renderTimeline(forceBottom = false) {
  const el = $("#timeline")
  if (forceBottom) state.stick = true
  const follow = state.stick || isStuck()
  const html = []
  let previous = null
  for (const message of state.messages) {
    const rendered = renderMessage(message, previous)
    if (rendered) html.push(rendered)
    if (message.type !== "idle") previous = message
  }
  const older = state.olderCursor
    ? `<button class="load-older" data-load-older ${state.loadingOlder ? "disabled" : ""}>${
        state.loadingOlder ? "loading…" : "load older messages"
      }</button>`
    : ""
  const body = [...html, renderDraft()].join("")
  el.innerHTML = body ? older + body : emptyState()
  if (follow) scrollBottom()
  renderJump()
  renderTodos()
}

function previousMessage(message) {
  const index = state.messages.findIndex((item) => item.id === message.id)
  for (let i = index - 1; i >= 0; i -= 1) {
    if (state.messages[i].type !== "idle") return state.messages[i]
  }
  return null
}

function renderMessageNode(message) {
  const node = document.querySelector(`article[data-id="${CSS.escape(message.id)}"]`)
  if (!node) {
    renderTimeline()
    return
  }
  const stick = state.stick || isStuck()
  const next = nodeFrom(renderMessage(message, previousMessage(message)))
  if (!next) {
    node.remove()
    return
  }
  node.replaceWith(next)
  if (stick) scrollBottom()
  if (message.type === "assistant") renderTodos()
}

/* ---------------------------------- todos ---------------------------------- */

function currentTodos() {
  for (let i = state.messages.length - 1; i >= 0; i -= 1) {
    const message = state.messages[i]
    if (message.type !== "assistant") continue
    const parts = message.content || []
    for (let j = parts.length - 1; j >= 0; j -= 1) {
      const part = parts[j]
      if (part?.type !== "tool" || !/todo/i.test(part.name || "")) continue
      const todos = part.state?.input?.todos
      if (Array.isArray(todos)) return todos
    }
  }
  return []
}

function renderTodos() {
  const el = $("#todos")
  const todos = currentTodos()
  const done = todos.filter((todo) => todo.status === "completed" || todo.status === "cancelled").length
  if (!todos.length || done === todos.length) {
    el.hidden = true
    el.innerHTML = ""
    return
  }
  const marks = { completed: "✓", in_progress: "•", cancelled: "×" }
  const items = state.todosOpen
    ? `<ul class="todo-list">${todos
        .map(
          (todo) => `<li class="todo ${esc(todo.status || "pending")}">
            <span class="todo-mark">[${marks[todo.status] || " "}]</span>
            <span class="todo-text">${esc(todo.content || todo.text || "")}</span>
          </li>`,
        )
        .join("")}</ul>`
    : ""
  el.innerHTML = `<button class="todo-head" data-todos-toggle>${state.todosOpen ? "▾" : "▸"} todos
    <span class="muted">${done}/${todos.length}</span></button>${items}`
  el.hidden = false
}

/* ------------------------------ prompt editing ----------------------------- */

function focusEditText() {
  const textarea = document.querySelector("[data-edit-text]")
  if (!textarea) return
  textarea.focus()
  textarea.setSelectionRange(textarea.value.length, textarea.value.length)
}

function updateEditRun() {
  const button = document.querySelector("[data-edit-run]")
  if (!button || !state.edit) return
  const reason =
    runBlockedReason(state.edit.text, state.busy, Boolean(state.edit.files?.length)) ||
    (state.editRunning ? "The prompt is sending. Wait." : "")
  button.disabled = Boolean(reason)
  button.title = reason || "Reset the history to this point and run the prompt"
}

function openEdit(messageID) {
  if (state.editRunning) return
  const message = messageById(messageID)
  if (!message || message.type !== "user") return
  const previous = messageById(state.edit?.messageID)
  state.edit = {
    messageID,
    text: message.text || "",
    files: message.files || [],
    agents: message.agents || [],
    skills: message.skills || [],
  }
  if (previous && previous.id !== messageID) renderMessageNode(previous)
  renderMessageNode(message)
  focusEditText()
}

function cancelEdit() {
  const draft = state.edit
  if (!draft) return
  state.edit = null
  const message = messageById(draft.messageID)
  if (message) {
    renderMessageNode(message)
    document.querySelector(`[data-edit="${CSS.escape(draft.messageID)}"]`)?.focus()
    return
  }
  renderTimeline()
}

async function revertTo(sessionID, messageID) {
  await api(`/api/session/${sessionID}/revert/stage`, {
    method: "POST",
    body: JSON.stringify({ messageID, files: false }),
  })
  try {
    await api(`/api/session/${sessionID}/revert/commit`, { method: "POST" })
  } catch (error) {
    await api(`/api/session/${sessionID}/revert`, { method: "DELETE" }).catch(() => {})
    throw error
  }
}

async function runEdit() {
  const draft = state.edit
  const sessionID = state.currentId
  if (!draft || !sessionID || state.editRunning) return
  if (runBlockedReason(draft.text, state.busy, Boolean(draft.files?.length))) return
  state.editRunning = true
  updateEditRun()
  if (messageById(draft.messageID)) {
    try {
      await revertTo(sessionID, draft.messageID)
    } catch (error) {
      state.editRunning = false
      updateEditRun()
      toast(`Cannot reset the history: ${error.message}`, "error")
      return
    }
  }
  await loadMessages(sessionID)
  try {
    await api(`/api/session/${sessionID}/prompt`, {
      method: "POST",
      body: JSON.stringify(promptPayload(draft, draft.text, state.skills)),
    })
  } catch (error) {
    state.editRunning = false
    loadActive().then(updateEditRun)
    toast(`The history is reset, but the prompt did not send. ${error.message}`, "error")
    return
  }
  setBusy(true, sessionID)
  state.edit = null
  state.editRunning = false
  renderTimeline(true)
  scrollBottom()
  scheduleReload(200)
}

/* --------------------------------- jump rail -------------------------------- */

function userMessages() {
  return state.messages.filter((message) => message.type === "user")
}

function renderJump() {
  const jump = $("#jump")
  const rail = $("#jump-rail")
  const list = $("#jump-list")
  const users = userMessages()
  if (!users.length) {
    jump.hidden = true
    rail.innerHTML = ""
    list.innerHTML = ""
    list.hidden = true
    return
  }
  jump.hidden = false
  const total = users.length
  const height = rail.clientHeight || 0
  const gap = total > 1 ? Math.min(16, Math.max(4, (height - 24) / (total - 1))) : 0
  const start = total > 1 ? (height - gap * (total - 1)) / 2 : height / 2
  rail.innerHTML = users
    .map((message, index) => {
      const top = start + index * gap
      return `<button class="jump-dot" style="top:${top}px" data-jump="${index}" title="${esc(
        snippet(message, 90),
      )}"></button>`
    })
    .join("")
  list.innerHTML = users
    .map((message, index) => `<button class="jump-item" data-jump="${index}">${esc(snippet(message, 110))}</button>`)
    .join("")
  updateJumpCurrent()
}

function updateJumpCurrent() {
  const users = userMessages()
  if (!users.length) return
  const timeline = $("#timeline")
  const rect = timeline.getBoundingClientRect()
  const center = rect.top + rect.height / 2
  let current = 0
  let best = Infinity
  users.forEach((message, index) => {
    const node = document.querySelector(`article[data-id="${CSS.escape(message.id)}"]`)
    if (!node) return
    const box = node.getBoundingClientRect()
    const distance = Math.abs(box.top + box.height / 2 - center)
    if (distance < best) {
      best = distance
      current = index
    }
  })
  document.querySelectorAll(".jump-dot").forEach((dot, index) => dot.classList.toggle("current", index === current))
}

let jumpHideTimer

function showJumpList() {
  clearTimeout(jumpHideTimer)
  if (!userMessages().length) return
  const list = $("#jump-list")
  list.hidden = false
  const current = [...document.querySelectorAll(".jump-dot")].findIndex((dot) => dot.classList.contains("current"))
  const item = list.querySelectorAll(".jump-item")[current]
  if (item) item.scrollIntoView({ block: "nearest" })
}

function hideJumpList() {
  $("#jump-list").hidden = true
  document.querySelectorAll(".jump-dot.hover, .jump-item.hover").forEach((node) => node.classList.remove("hover"))
}

function scheduleJumpHide() {
  clearTimeout(jumpHideTimer)
  jumpHideTimer = setTimeout(hideJumpList, 140)
}

function highlightJump(index) {
  document.querySelectorAll(".jump-dot").forEach((dot, position) => dot.classList.toggle("hover", position === index))
  const items = [...document.querySelectorAll(".jump-item")]
  items.forEach((item, position) => item.classList.toggle("hover", position === index))
  const item = items[index]
  if (item) item.scrollIntoView({ block: "nearest" })
}

function jumpTo(index) {
  const message = userMessages()[index]
  if (!message) return
  const node = document.querySelector(`article[data-id="${CSS.escape(message.id)}"]`)
  if (!node) return
  const timeline = $("#timeline")
  const top = node.getBoundingClientRect().top - timeline.getBoundingClientRect().top + timeline.scrollTop - 14
  timeline.scrollTo({ top: Math.max(0, top), behavior: "smooth" })
  node.classList.add("flash")
  setTimeout(() => node.classList.remove("flash"), 1000)
  state.stick = false
  hideJumpList()
}

function visibleSessions() {
  if (!state.query) return state.sessions
  const query = state.query.toLowerCase()
  const local = state.sessions.filter(
    (session) =>
      (session.title || "").toLowerCase().includes(query) ||
      (session.location?.directory || "").toLowerCase().includes(query),
  )
  if (!state.searchResults) return local
  const merged = new Map(state.searchResults.map((session) => [session.id, session]))
  for (const session of local) merged.set(session.id, session)
  return [...merged.values()].sort(sortByPrompted)
}

function setQuery(value) {
  state.query = value
  state.searchResults = null
  $("#search-clear").hidden = !value
  renderSessions()
  clearTimeout(state.searchTimer)
  if (!value) {
    state.searchToken += 1
    return
  }
  state.searchTimer = setTimeout(() => searchSessions(value), 250)
}

async function searchSessions(query) {
  const token = ++state.searchToken
  try {
    const body = await api(
      `/api/session?limit=100&order=desc&archived=false&search=${encodeURIComponent(query)}`,
    )
    if (token !== state.searchToken || state.query !== query) return
    state.searchResults = body.data || []
    renderSessions()
  } catch (error) {
    if (token === state.searchToken && state.query === query) toast(error.message, "error")
  }
}

function clearSearch() {
  const input = $("#session-search")
  input.value = ""
  setQuery("")
  input.focus()
}

function sessionRow(session, childCount = 0, collapsed = false) {
  const family = state.sessions.filter((item) => item.parentID === session.id)
  const waiting =
    state.questions.has(session.id) || family.some((item) => state.questions.has(item.id))
  const running = state.active.has(session.id) || family.some((item) => state.active.has(item.id))
  const dot = waiting ? "waiting" : running ? "running" : ""
  const title = session.title?.trim() || "untitled"
  const directory = session.location?.directory || ""
  const short = directory ? directory.split("/").filter(Boolean).pop() : ""
  const sub = Boolean(session.parentID)
  const hasSubs = childCount > 0
  const fold = hasSubs
    ? `<button class="session-fold" data-fold="${esc(session.id)}" title="${
        collapsed ? "Show" : "Hide"
      } ${childCount} subagent${childCount === 1 ? "" : "s"}">${collapsed ? "▸" : "▾"}</button>`
    : ""
  return `<div class="session-wrap ${session.id === state.currentId ? "current" : ""}">
    <button class="session ${session.id === state.currentId ? "current" : ""} ${
      sub ? "sub" : ""
    } ${hasSubs ? "has-subs" : ""}" data-session="${esc(session.id)}">
      <span class="s-dot ${dot}"></span>
      <span class="s-body">
        <span class="s-title">${sub ? `<span class="s-arrow">↳</span> ` : ""}${esc(title)}</span>
        <span class="s-meta">${ago(promptTime(session))}${
          short ? ` · <span class="s-dir">${esc(short)}</span>` : ""
        }${hasSubs ? ` · ${childCount} sub` : ""}</span>
      </span>
    </button>
    ${fold}
    <button class="session-more" data-more="${esc(session.id)}" title="Session actions">⋯</button>
  </div>`
}

function sessionTree(sessions) {
  const roots = sessions.filter((session) => !session.parentID).sort(sortByPrompted)
  const rootIds = new Set(roots.map((session) => session.id))
  const groups = new Map()
  const orphans = []
  for (const session of sessions) {
    if (!session.parentID) continue
    if (!rootIds.has(session.parentID)) {
      orphans.push(session)
      continue
    }
    const group = groups.get(session.parentID) || []
    group.push(session)
    groups.set(session.parentID, group)
  }
  return { roots, groups, orphans: orphans.sort(sortByPrompted) }
}

function sessionRows(roots, groups) {
  const rows = []
  for (const root of roots) {
    const children = (groups.get(root.id) || []).sort(sortByPrompted)
    const collapsed = !state.query && state.collapsedSessions.has(root.id)
    rows.push(sessionRow(root, children.length, collapsed))
    if (collapsed) continue
    for (const child of children) rows.push(sessionRow(child))
  }
  return rows
}

function olderHead(count, open) {
  return `<button class="older-head" data-older aria-expanded="${open}" title="${
    open ? "Hide" : "Show"
  } ${count} older session${count === 1 ? "" : "s"}">
    <span class="older-arrow">${open ? "▾" : "▸"}</span>
    <span>older</span>
    <span class="older-count">${count}</span>
  </button>`
}

function renderSessions() {
  const list = $("#session-list")
  const sessions = visibleSessions()
  if (!sessions.length) {
    list.innerHTML = `<div class="side-empty">${state.query ? "no matches" : "no sessions"}</div>`
    return
  }
  const scroll = list.scrollTop
  const now = Date.now()
  const { roots, groups, orphans } = sessionTree(sessions)
  const recent = roots.filter((session) => !isOlderThanWeek(session, now))
  const older = roots.filter((session) => isOlderThanWeek(session, now))
  const open = Boolean(state.query) || state.olderOpen
  const olderRows = sessionRows(older, groups)
  const html = sessionRows(recent, groups)
  if (olderRows.length) {
    if (!state.query) html.push(olderHead(olderRows.length, open))
    if (open) html.push(...olderRows)
  }
  for (const orphan of orphans) html.push(sessionRow(orphan))
  list.innerHTML = html.join("")
  list.scrollTop = scroll
}

function updateHeader() {
  const session = state.sessions.find((item) => item.id === state.currentId)
  const title = session?.title || (state.currentId ? "session" : "no session")
  $("#session-title").textContent = session?.parentID ? `↳ ${title}` : title
  $("#session-dir").textContent = session?.location?.directory || ""
  const model = currentModel()
  const pill = $("#model-pill")
  if (state.currentId) {
    pill.textContent = model ? modelName(model) : "select model"
    pill.title = model
      ? `${model.providerID}/${model.id}${model.variant ? ` · ${model.variant}` : ""} — select model`
      : "Select model"
    pill.hidden = false
  } else {
    pill.hidden = true
  }
  const effort = $("#effort-pill")
  const variants = modelVariants(model)
  if (state.currentId && model && variants.length) {
    effort.textContent = effortLabel(model.variant || "default")
    effort.title = "Reasoning effort"
    effort.hidden = false
  } else {
    effort.hidden = true
  }
  const lastAssistant = [...state.messages].reverse().find((message) => message.type === "assistant")
  const agentPill = $("#agent-pill")
  if (state.currentId && state.agents.length) {
    agentPill.textContent = titleCase(currentAgent())
    agentPill.hidden = false
  } else {
    agentPill.hidden = true
  }
  $("#changes-pill").hidden = !state.currentId
  const runningTool = lastAssistant?.content?.some(
    (part) => part.type === "tool" && part.state?.status === "running",
  )
  $("#background").hidden = !runningTool
  $("#stop").hidden = !state.busy
}

const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]
let frame = 0

function updateWorkbar() {
  const bar = $("#workbar")
  if (!bar) return
  const waiting = state.currentId && state.questions.has(state.currentId)
  bar.dataset.state = waiting ? "waiting" : state.busy ? "working" : "idle"
}

function usageParts() {
  const go = state.limits?.go
  if (!go) return ""
  return [
    ["5-hour", go.rolling],
    ["weekly", go.weekly],
    ["monthly", go.monthly],
  ]
    .filter(([, meter]) => meter)
    .map(([label, meter]) => {
      const tone = meter.limited || meter.percent >= 90 ? " bad" : meter.percent >= 70 ? " warn" : ""
      const reset = meter.resetsAt ? `, resets ${fullStamp(meter.resetsAt)}` : ""
      return `<span class="usage${tone}" title="${label} usage${reset}">${label} ${Math.round(
        meter.percent,
      )}%</span>`
    })
    .join(`<span class="sep">·</span>`)
}

function contextPart() {
  const last = [...state.messages]
    .reverse()
    .find((message) => message.type === "assistant" && message.tokens)
  const entry = modelEntry(last?.model) || modelEntry(currentModel())
  return contextMeter(last?.tokens, entry?.limit?.context, modelName(entry))
}

function updateStatus() {
  const last = [...state.messages].reverse().find((message) => message.type === "assistant")
  const tokens = last?.tokens ? (last.tokens.input || 0) + (last.tokens.output || 0) : 0
  const waiting = state.currentId && state.questions.has(state.currentId)
  const parts = []
  parts.push(
    waiting
      ? `<span class="waiting">waiting</span>`
      : state.busy
        ? `<span class="spin">${frames[frame % frames.length]}</span><span class="working">working</span>`
        : `<span class="idle-dot"></span><span>idle</span>`,
  )
  if (tokens) parts.push(`<span>${fmtNum(tokens)} tok</span>`)
  const cost = currentSession()?.cost
  if (cost > 0) parts.push(`<span title="Session cost">$${cost.toFixed(cost < 1 ? 3 : 2)}</span>`)
  const context = contextPart()
  if (context) parts.push(context)
  const usage = usageParts()
  if (usage) parts.push(usage)
  $("#status").innerHTML = parts.join(`<span class="sep">·</span>`)
  updateWorkbar()
}

function setBusy(value, sessionID) {
  const id = sessionID || state.currentId
  let changed = false
  if (id) {
    const before = state.active.has(id)
    if (value) state.active.add(id)
    else state.active.delete(id)
    changed = before !== value
  }
  if (!sessionID || sessionID === state.currentId) state.busy = value
  updateHeader()
  updateStatus()
  if (changed) renderSessions()
  updateEditRun()
}

function setConnected(value) {
  state.connected = value
  const el = $("#conn")
  el.classList.toggle("on", value)
  el.querySelector("span").textContent = value ? "connected" : "reconnecting"
}

/* ---------------------------------- data ----------------------------------- */

async function loadSessions(select = true) {
  try {
    const body = await api("/api/session?limit=100&order=desc&archived=false")
    state.sessions = body.data || []
    seedRecentDirs(state.sessions)
    if (state.currentId && !state.sessions.some((session) => session.id === state.currentId)) {
      try {
        const current = await api(`/api/session/${state.currentId}`)
        const session = current.data || current
        if (session?.id) state.sessions.unshift(session)
      } catch {
        /* the session may be gone */
      }
    }
    renderSessions()
    if (select) {
      const id =
        state.currentId && state.sessions.some((session) => session.id === state.currentId)
          ? state.currentId
          : state.sessions[0]?.id
      if (id) await selectSession(id)
    } else if (
      state.currentId &&
      !state.sessions.some((session) => session.id === state.currentId) &&
      state.sessions[0]
    ) {
      await selectSession(state.sessions[0].id)
    }
  } catch (error) {
    if (select) toast(error.message, "error")
  }
}

async function loadActive() {
  try {
    const body = await api("/api/session/active")
    state.active = new Set(Object.keys(body.data || {}))
    if (state.currentId) state.busy = state.active.has(state.currentId)
    renderSessions()
    updateStatus()
  } catch {
    /* ignore */
  }
}

async function loadModels() {
  try {
    const body = await api("/api/model")
    const list = body.data || body
    if (!Array.isArray(list)) return
    state.modelList = selectableModels(list).sort(compareModels)
    for (const model of state.modelList) {
      state.models.set(`${model.providerID}/${model.id}`, model.name || model.id)
    }
  } catch {
    /* ignore */
  }
}

async function loadLimits() {
  try {
    const body = await api("/api/experimental/usage/limits")
    state.limits = body.data || null
  } catch {
    state.limits = null
  }
  updateStatus()
}

async function loadCommands(directory) {
  try {
    const params = new URLSearchParams()
    if (directory) params.set("location[directory]", directory)
    const body = await api(`/api/command${params.toString() ? `?${params}` : ""}`)
    const list = body.data || body
    if (Array.isArray(list)) state.commands = list
  } catch {
    /* ignore */
  }
}

async function loadSkills(directory) {
  const token = ++state.skillLoadToken
  try {
    const params = new URLSearchParams()
    if (directory) params.set("location[directory]", directory)
    const body = await api(`/api/skill${params.toString() ? `?${params}` : ""}`)
    if (token !== state.skillLoadToken) return
    const list = body.data || body
    if (!Array.isArray(list)) return
    state.skills = list.map((skill) => ({
      id: skill.id,
      name: skill.name || skill.id,
      description: skill.description || "",
      autoinvoke: skill.autoinvoke !== false,
      path: skill.path,
    }))
  } catch {
    /* ignore */
  }
}

async function loadQuestions() {
  try {
    const [permissions, forms] = await Promise.all([api("/api/permission/request"), api("/api/form")])
    const questions = new Set((permissions.data || []).map((request) => request.sessionID))
    for (const form of forms.data || []) {
      if (form.sessionID) questions.add(form.sessionID)
    }
    if (state.currentId && (state.permissions.length || state.forms.length)) questions.add(state.currentId)
    state.questions = questions
  } catch {
    /* keep the last known set */
  }
  renderSessions()
  updateStatus()
}

async function loadMessages(sessionID) {
  const token = ++state.loadToken
  try {
    const body = await api(`/api/session/${sessionID}/message?limit=200&order=desc`)
    if (token !== state.loadToken || state.currentId !== sessionID) return
    const fresh = (body.data || []).slice().reverse()
    const oldest = fresh[0]?.time?.created
    const loadedOlder = Boolean(state.loadedOlder && state.messages.length)
    if (loadedOlder && oldest !== undefined) {
      const ids = new Set(fresh.map((message) => message.id))
      const kept = state.messages.filter(
        (message) => !ids.has(message.id) && (message.time?.created || 0) < oldest,
      )
      state.messages = [...kept, ...fresh]
    } else {
      state.messages = fresh
      state.olderCursor = fresh.length >= 200 ? body.cursor?.next || null : null
    }
    renderTimeline(!loadedOlder)
    updateHeader()
    updateStatus()
    if (state.active.has(sessionID)) setBusy(true, sessionID)
  } catch (error) {
    toast(error.message, "error")
  }
}

async function loadOlderMessages() {
  const sessionID = state.currentId
  const cursor = state.olderCursor
  if (!sessionID || !cursor || state.loadingOlder) return
  state.loadingOlder = true
  renderTimeline()
  const el = $("#timeline")
  const fromBottom = el.scrollHeight - el.scrollTop
  try {
    const body = await api(
      `/api/session/${sessionID}/message?limit=200&cursor=${encodeURIComponent(cursor)}`,
    )
    if (state.currentId !== sessionID) return
    const older = (body.data || []).slice().reverse()
    const ids = new Set(state.messages.map((message) => message.id))
    state.messages = [...older.filter((message) => !ids.has(message.id)), ...state.messages]
    state.olderCursor = older.length >= 200 ? body.cursor?.next || null : null
    state.loadedOlder = true
  } catch (error) {
    toast(error.message, "error")
  } finally {
    state.loadingOlder = false
    if (state.currentId === sessionID) {
      state.stick = false
      renderTimeline()
      el.scrollTop = el.scrollHeight - fromBottom
    }
  }
}

function locationQuery(directory) {
  const params = new URLSearchParams()
  if (directory) params.set("location[directory]", directory)
  return params.toString() ? `?${params}` : ""
}

async function loadAgents(directory) {
  try {
    const body = await api(`/api/agent${locationQuery(directory)}`)
    const list = body.data || body
    if (!Array.isArray(list)) return
    state.agents = list.filter((agent) => agent.mode !== "subagent" && !agent.hidden)
  } catch {
    state.agents = []
  }
  updateHeader()
}

async function loadMcp() {
  try {
    const body = await api(`/api/mcp${locationQuery(currentSession()?.location?.directory)}`)
    state.mcp = body.data || []
  } catch {
    state.mcp = []
  }
  renderMcp()
}

async function refreshSession(sessionID) {
  if (!sessionID) return
  try {
    const body = await api(`/api/session/${sessionID}`)
    const fresh = body.data || body
    const index = state.sessions.findIndex((item) => item.id === sessionID)
    if (index !== -1 && fresh?.id) state.sessions[index] = { ...state.sessions[index], ...fresh }
    if (sessionID === state.currentId) {
      updateHeader()
      updateStatus()
    }
  } catch {
    /* ignore */
  }
}

async function loadPermissions(sessionID) {
  try {
    const body = await api(`/api/session/${sessionID}/permission`)
    if (state.currentId !== sessionID) return
    state.permissions = body.data || []
    renderPermissions()
  } catch {
    /* ignore */
  }
}

async function loadForms(sessionID) {
  try {
    const body = await api(`/api/session/${sessionID}/form`)
    if (state.currentId !== sessionID) return
    state.forms = (body.data || []).filter((form) => !form.state || form.state.status === "pending")
    renderForm()
  } catch {
    /* ignore */
  }
}

async function selectSession(sessionID) {
  if (!sessionID) return
  stopDirEdit()
  closeModelMenu()
  closeEffortMenu()
  closeSessionMenu()
  closePromptMenu()
  state.mentions = []
  state.skillMentions = []
  const token = ++state.selectToken
  state.currentId = sessionID
  localStorage.setItem("ocweb.session", sessionID)
  const target = state.sessions.find((item) => item.id === sessionID)
  if (target?.parentID && state.collapsedSessions.has(target.parentID)) {
    state.collapsedSessions.delete(target.parentID)
    persistCollapsedSessions()
  }
  if (target && isOlderThanWeek(target)) state.olderOpen = true
  state.messages = []
  state.olderCursor = null
  state.loadedOlder = false
  state.loadingOlder = false
  closeAgentMenu()
  closeDiff()
  state.edit = null
  state.editRunning = false
  state.permissions = []
  state.forms = []
  state.formKey = null
  state.formAnswers = {}
  state.formCustom = {}
  state.busy = state.active.has(sessionID)
  state.stick = true
  renderSessions()
  if (window.innerWidth > 820) {
    document.querySelector(".session.current")?.scrollIntoView({ block: "center" })
  }
  renderTimeline(true)
  updateHeader()
  updateStatus()
  renderPermissions()
  renderForm()
  const session = state.sessions.find((item) => item.id === sessionID)
  await Promise.all([
    loadMessages(sessionID),
    loadPermissions(sessionID),
    loadForms(sessionID),
    loadCommands(session?.location?.directory),
    loadSkills(session?.location?.directory),
    loadAgents(session?.location?.directory),
    loadMcp(),
  ])
  if (token !== state.selectToken) return
  updateHeader()
}

function upsertMessage(message) {
  if (!message || !message.id) return
  const index = state.messages.findIndex((item) => item.id === message.id)
  if (index === -1) {
    state.messages.push(message)
    state.messages.sort((a, b) => (a.time?.created || 0) - (b.time?.created || 0))
    renderTimeline()
  } else {
    state.messages[index] = message
    renderMessageNode(message)
  }
  updateHeader()
  updateStatus()
}

function applyContent(messageID, content) {
  let value = content
  if (typeof value === "string") {
    try {
      value = JSON.parse(value)
    } catch {
      return
    }
  }
  const message = messageById(messageID)
  if (!message) {
    scheduleMessage(messageID)
    return
  }
  message.content = value
  renderMessageNode(message)
  updateStatus()
}

function scheduleMessage(messageID) {
  if (!messageID || !state.currentId) return
  clearTimeout(state.pending.get(messageID))
  state.pending.set(
    messageID,
    setTimeout(async () => {
      state.pending.delete(messageID)
      try {
        const body = await api(`/api/session/${state.currentId}/message/${messageID}`)
        upsertMessage(body.data)
      } catch {
        /* ignore */
      }
    }, 100),
  )
}

function scheduleReload(delay = 180) {
  clearTimeout(state.reloadTimer)
  state.reloadTimer = setTimeout(() => {
    if (state.currentId) loadMessages(state.currentId)
  }, delay)
}

function scheduleSessions() {
  clearTimeout(state.sessionsTimer)
  state.sessionsTimer = setTimeout(() => loadSessions(false), 400)
}

/* --------------------------------- events ---------------------------------- */

function handleEvent(event) {
  const data = event.data || {}
  const type = event.type
  const sessionID = data.sessionID
  if (type === "server.connected") {
    setConnected(true)
    loadActive()
    return
  }
  if (type === "skill.updated") {
    loadSkills(currentSession()?.location?.directory || state.recentDirs[0])
    return
  }
  if (type === "permission.asked") {
    if (sessionID) state.questions.add(sessionID)
    renderSessions()
    updateStatus()
    if (sessionID === state.currentId) loadPermissions(sessionID)
    return
  }
  if (type === "permission.replied") {
    state.permissions = state.permissions.filter((item) => item.id !== data.id)
    renderPermissions()
    loadQuestions()
    return
  }
  if (type === "form.created") {
    const form = data.form
    if (form?.sessionID) {
      state.questions.add(form.sessionID)
      renderSessions()
      updateStatus()
      if (form.sessionID === state.currentId) loadForms(form.sessionID)
    }
    return
  }
  if (type === "form.replied" || type === "form.cancelled") {
    if (data.sessionID === state.currentId) loadForms(data.sessionID)
    loadQuestions()
    return
  }
  if (type.startsWith("session.")) {
    if (
      type === "session.created" ||
      type === "session.renamed" ||
      type === "session.deleted" ||
      type === "session.model.selected" ||
      type === "session.agent.selected"
    ) {
      scheduleSessions()
    }
    if (type === "session.execution.started") setBusy(true, sessionID)
    if (
      type === "session.execution.succeeded" ||
      type === "session.execution.failed" ||
      type === "session.execution.interrupted" ||
      type === "session.idle"
    ) {
      setBusy(false, sessionID)
      if (type === "session.execution.succeeded" || type === "session.execution.failed") {
        loadLimits()
        refreshSession(sessionID)
      }
      if (sessionID === state.currentId) scheduleReload(120)
    }
    if (sessionID !== state.currentId) return
    if (type === "session.message.content.updated") {
      applyContent(data.messageID, data.content)
      return
    }
    if (type === "session.inbox.enqueued" || type === "session.inbox.delivered") {
      scheduleReload(160)
      return
    }
    if (type.startsWith("session.tool.") || type.startsWith("session.step.")) {
      if (data.assistantMessageID) scheduleMessage(data.assistantMessageID)
      if (type !== "session.tool.progress") setBusy(true, sessionID)
      return
    }
    if (type.startsWith("session.text.") || type.startsWith("session.reasoning.")) {
      if (data.assistantMessageID) scheduleMessage(data.assistantMessageID)
      if (type.endsWith(".started") || type.endsWith(".delta")) setBusy(true, sessionID)
    }
  }
}

function connect() {
  const source = new EventSource("/api/event")
  source.onopen = () => setConnected(true)
  source.onerror = () => setConnected(false)
  source.onmessage = (event) => {
    let data
    try {
      data = JSON.parse(event.data)
    } catch {
      return
    }
    handleEvent(data)
  }
}

/* ------------------------------- permissions ------------------------------- */

function syncCurrentQuestion() {
  if (!state.currentId) return
  if (state.permissions.length || state.forms.length) state.questions.add(state.currentId)
  else state.questions.delete(state.currentId)
  renderSessions()
  updateStatus()
}

function renderPermissions() {
  const wrap = $("#perm-wrap")
  const permission = state.permissions[0]
  if (!permission) {
    wrap.hidden = true
    syncCurrentQuestion()
    return
  }
  wrap.hidden = false
  $("#perm-action").textContent = permission.action || "unknown action"
  $("#perm-resources").textContent = (permission.resources || []).join("\n")
  $("#perm-message").textContent = permission.message || ""
  $("#perm-queue").textContent =
    state.permissions.length > 1 ? `${state.permissions.length - 1} more waiting` : ""
  syncCurrentQuestion()
}

async function replyPermission(decision) {
  const permission = state.permissions[0]
  if (!permission) return
  try {
    await api(`/api/session/${permission.sessionID}/permission/${permission.id}/reply`, {
      method: "POST",
      body: JSON.stringify({ decision }),
    })
    state.permissions = state.permissions.filter((item) => item.id !== permission.id)
    renderPermissions()
  } catch (error) {
    toast(error.message, "error")
  }
}

/* ----------------------------------- forms ---------------------------------- */

function currentForm() {
  return state.forms[0] || null
}

function renderFormField(field) {
  if (field.hidden) return ""
  const label = `<div class="form-label">${esc(field.title || field.key)}${
    field.required ? ` <span class="req">*</span>` : ""
  }</div>`
  const desc = field.description ? `<div class="form-desc">${esc(field.description)}</div>` : ""
  const value = state.formAnswers[field.key]
  if (field.type === "string" && field.options?.length) {
    const customText = state.formCustom[field.key] || ""
    const isCustom =
      value === "__custom__" ||
      (field.custom && value !== "" && value !== undefined && !field.options.some((option) => option.value === value))
    const options = field.options
      .map(
        (option) => `<label class="form-option">
          <input type="radio" name="f-${esc(field.key)}" value="${esc(option.value)}" data-key="${esc(field.key)}" ${
            value === option.value ? "checked" : ""
          } />
          <span><span class="opt-label">${esc(option.label)}</span>${
            option.description ? `<span class="opt-desc">${esc(option.description)}</span>` : ""
          }</span>
        </label>`,
      )
      .join("")
    const custom = field.custom
      ? `<label class="form-option">
          <input type="radio" name="f-${esc(field.key)}" value="__custom__" data-key="${esc(field.key)}" ${
            isCustom ? "checked" : ""
          } />
          <span class="opt-label">Other</span>
        </label>
        <input class="form-field-text" data-custom="${esc(field.key)}" placeholder="Type a value" value="${esc(
          customText || (isCustom ? value : ""),
        )}" />`
      : ""
    return `<div class="form-field">${label}${desc}${options}${custom}</div>`
  }
  if (field.type === "string") {
    return `<div class="form-field">${label}${desc}<input class="form-field-text" data-key="${esc(field.key)}" value="${esc(
      value || "",
    )}" placeholder="${esc(field.placeholder || "")}" /></div>`
  }
  if (field.type === "boolean") {
    return `<div class="form-field">${label}${desc}<label class="form-option"><input type="checkbox" data-key="${esc(
      field.key,
    )}" ${value ? "checked" : ""} /> <span class="opt-label">yes</span></label></div>`
  }
  if (field.type === "number" || field.type === "integer") {
    return `<div class="form-field">${label}${desc}<input class="form-field-text" type="number" step="${
      field.type === "integer" ? "1" : "any"
    }" data-key="${esc(field.key)}" value="${value ?? ""}" /></div>`
  }
  if (field.type === "multiselect") {
    const selected = Array.isArray(value) ? value : []
    const options = (field.options || [])
      .map(
        (option) => `<label class="form-option">
          <input type="checkbox" data-multi="${esc(field.key)}" value="${esc(option.value)}" ${
            selected.includes(option.value) ? "checked" : ""
          } />
          <span><span class="opt-label">${esc(option.label)}</span>${
            option.description ? `<span class="opt-desc">${esc(option.description)}</span>` : ""
          }</span>
        </label>`,
      )
      .join("")
    return `<div class="form-field">${label}${desc}${options}</div>`
  }
  if (field.type === "external") {
    return `<div class="form-field">${label}${desc}<a class="form-link" href="${esc(
      field.url,
    )}" target="_blank" rel="noreferrer">open</a></div>`
  }
  return ""
}

function renderForm() {
  const wrap = $("#form-wrap")
  const form = currentForm()
  if (!form) {
    wrap.hidden = true
    syncCurrentQuestion()
    return
  }
  if (state.formKey !== form.id) {
    state.formKey = form.id
    state.formAnswers = {}
    state.formCustom = {}
    for (const field of form.fields || []) {
      if (field.default !== undefined) state.formAnswers[field.key] = field.default
      else if (field.type === "boolean") state.formAnswers[field.key] = false
      else if (field.type === "multiselect") state.formAnswers[field.key] = []
      else state.formAnswers[field.key] = ""
    }
  }
  wrap.hidden = false
  $("#form-title").textContent = form.title || "question"
  $("#form-fields").innerHTML = (form.fields || []).map(renderFormField).join("")
  $("#form-queue").textContent = state.forms.length > 1 ? `${state.forms.length - 1} more waiting` : ""
  syncCurrentQuestion()
}

async function submitForm() {
  const form = currentForm()
  if (!form) return
  const answer = {}
  for (const field of form.fields || []) {
    if (field.hidden || field.type === "external") continue
    let value = state.formAnswers[field.key]
    if (field.type === "string" && field.custom && value === "__custom__") {
      value = state.formCustom[field.key] || ""
    }
    const empty =
      value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0)
    if (field.required && empty) {
      toast(`Answer "${field.title || field.key}"`, "error")
      return
    }
    if (empty) continue
    if (field.type === "number" || field.type === "integer") value = Number(value)
    answer[field.key] = value
  }
  try {
    await api(`/api/session/${form.sessionID}/form/${form.id}/reply`, {
      method: "POST",
      body: JSON.stringify({ answer }),
    })
    state.forms = state.forms.filter((item) => item.id !== form.id)
    state.formKey = null
    renderForm()
    toast("Answer sent")
    scheduleReload(120)
    loadQuestions()
  } catch (error) {
    toast(error.message, "error")
  }
}

async function cancelForm() {
  const form = currentForm()
  if (!form) return
  try {
    await api(`/api/session/${form.sessionID}/form/${form.id}`, { method: "DELETE" })
    state.forms = state.forms.filter((item) => item.id !== form.id)
    state.formKey = null
    renderForm()
    loadQuestions()
  } catch (error) {
    toast(error.message, "error")
  }
}

/* -------------------------------- prompt menu ------------------------------- */

const LOCAL_COMMANDS = [
  { name: "new", description: "create a new session" },
  { name: "model", description: "select the model" },
  { name: "effort", description: "select the effort level" },
  { name: "agent", description: "select the agent" },
  { name: "stop", description: "interrupt the current run" },
  { name: "background", description: "send blocking tools to the background" },
  { name: "compact", description: "compact the session history" },
  { name: "fork", description: "fork the current session" },
  { name: "diff", description: "show the files this session changed" },
  { name: "mcp", description: "show the MCP server status" },
  { name: "rename", description: "rename the current session" },
  { name: "delete", description: "delete the current session" },
  { name: "dir", description: "change the working directory" },
  { name: "help", description: "show keyboard shortcuts" },
  { name: "skills", description: "attach a skill to the prompt" },
  { name: "clear", description: "clear the prompt" },
]

async function stopSession() {
  if (!state.currentId) return
  try {
    await api(`/api/session/${state.currentId}/interrupt`, { method: "POST" })
  } catch (error) {
    toast(error.message, "error")
  }
}

async function sendToBackground() {
  if (!state.currentId) return
  try {
    await api(`/api/session/${state.currentId}/background`, { method: "POST" })
    toast("Moved to background")
  } catch (error) {
    toast(error.message, "error")
  }
}

function runLocalCommand(name) {
  const input = $("#input")
  switch (name) {
    case "new":
      createSession().catch((error) => toast(error.message, "error"))
      return true
    case "model":
      if (state.currentId) openModelMenu()
      return true
    case "effort":
      if (state.currentId) openEffortMenu()
      return true
    case "stop":
      stopSession()
      return true
    case "background":
      sendToBackground()
      return true
    case "agent":
      if (state.currentId) openAgentMenu()
      return true
    case "compact":
      compactSession(state.currentId)
      return true
    case "fork":
      forkSession(state.currentId)
      return true
    case "diff":
      openDiff()
      return true
    case "mcp":
      openMcpMenu()
      return true
    case "rename":
      if (state.currentId) openSessionDialog("rename", state.currentId)
      return true
    case "delete":
      if (state.currentId) openSessionDialog("delete", state.currentId)
      return true
    case "dir":
      startDirEdit()
      return true
    case "help":
      openKeys()
      return true
    case "skills":
      openSkills()
      return true
    case "clear":
      input.value = ""
      state.attachments = []
      state.mentions = []
      state.skillMentions = []
      closePromptMenu()
      renderAttachments()
      autoGrow()
      return true
    default:
      return false
  }
}

function commandItems(query) {
  const q = query.toLowerCase()
  const local = LOCAL_COMMANDS.map((command) => ({ ...command, local: true }))
  const names = new Set(local.map((command) => command.name))
  const server = state.commands.map((command) => ({ ...command, local: false }))
  return [...local, ...server.filter((command) => !names.has(command.name))].filter(
    (command) =>
      !q ||
      command.name.toLowerCase().includes(q) ||
      (command.description || "").toLowerCase().includes(q),
  )
}

function renderPromptMenu() {
  const menu = $("#prompt-menu")
  const prompt = state.prompt
  if (!prompt.mode) {
    menu.hidden = true
    return
  }
  $("#prompt-menu-head").textContent =
    { command: "commands", mention: "skills & files", skill: "skills", file: "files" }[prompt.mode] || ""
  const list = $("#prompt-menu-list")
  if (!prompt.items.length) {
    list.innerHTML = `<div class="prompt-empty">no matches</div>`
    menu.hidden = false
    return
  }
  list.innerHTML = prompt.items
    .map((item, index) => {
      const active = index === prompt.index ? " active" : ""
      if (item.kind === "file") {
        return `<button class="prompt-item file${active}" data-index="${index}">
          <span class="prompt-name">${esc(item.path)}</span>
          <span class="prompt-tag">file</span>
        </button>`
      }
      if (item.kind === "skill") {
        return `<button class="prompt-item skill${active}" data-index="${index}">
          <span class="prompt-name">${esc(item.name)}</span>
          <span class="prompt-desc">${esc(item.description || item.id)}</span>
          <span class="prompt-tag">skill</span>
        </button>`
      }
      return `<button class="prompt-item${active}" data-index="${index}">
        <span class="prompt-name">/${esc(item.name)}</span>
        <span class="prompt-desc">${esc(item.description || "")}</span>
        <span class="prompt-tag">${item.local ? "client" : "command"}</span>
      </button>`
    })
    .join("")
  menu.hidden = false
}

function openPromptMenu(mode, items, token = null) {
  state.prompt = { mode, items, index: 0, token }
  renderPromptMenu()
}

function closePromptMenu() {
  state.promptToken += 1
  clearTimeout(state.promptTimer)
  state.prompt = { mode: null, items: [], index: 0, token: null }
  $("#prompt-menu").hidden = true
}

function movePrompt(delta) {
  const prompt = state.prompt
  if (!prompt.mode || !prompt.items.length) return
  prompt.index = (prompt.index + delta + prompt.items.length) % prompt.items.length
  renderPromptMenu()
}

function currentSession() {
  return state.sessions.find((item) => item.id === state.currentId) || null
}

async function fetchFileItems(query) {
  const directory = currentSession()?.location?.directory || state.recentDirs[0] || ""
  let body
  if (query) {
    const params = new URLSearchParams({ query, type: "file", limit: "20" })
    if (directory) params.set("location[directory]", directory)
    body = await api(`/api/fs/find?${params}`)
  } else {
    const params = new URLSearchParams({ path: "." })
    if (directory) params.set("location[directory]", directory)
    body = await api(`/api/fs/list?${params}`)
  }
  return (body.data || [])
    .filter((entry) => entry.type === "file")
    .map((entry) => ({ kind: "file", path: entry.path }))
}

function skillMatches(query) {
  const q = query.toLowerCase()
  return state.skills.filter(
    (skill) =>
      !q ||
      skill.id.toLowerCase().includes(q) ||
      skill.name.toLowerCase().includes(q) ||
      skill.description.toLowerCase().includes(q),
  )
}

async function searchMentions(query, start, end, token) {
  const skills = skillMatches(query).map((skill) => ({ kind: "skill", ...skill }))
  let files = []
  try {
    files = await fetchFileItems(query)
  } catch {
    /* keep the skills */
  }
  if (token !== state.promptToken) return
  const items = [...skills, ...files]
  if (items.length) openPromptMenu("mention", items, { start, end })
  else closePromptMenu()
}

function detectPrompt() {
  const input = $("#input")
  const text = input.value
  const caret = input.selectionStart ?? text.length
  const before = text.slice(0, caret)
  if (text.startsWith("/") && !/\s/.test(text.slice(0, caret))) {
    const items = commandItems(text.slice(1, caret)).map((command) => ({ kind: "command", ...command }))
    if (items.length) openPromptMenu("command", items)
    else closePromptMenu()
    return
  }
  const at = before.lastIndexOf("@")
  if (at !== -1 && (at === 0 || /\s/.test(before[at - 1])) && !before.slice(at).includes("\n")) {
    const query = before.slice(at + 1)
    clearTimeout(state.promptTimer)
    const token = ++state.promptToken
    state.promptTimer = setTimeout(() => searchMentions(query, at, caret, token), 120)
    return
  }
  closePromptMenu()
}

function insertCommand(name) {
  const input = $("#input")
  input.value = `/${name} `
  input.focus()
  autoGrow()
  closePromptMenu()
}

function insertMention(path) {
  const prompt = state.prompt
  if (!prompt.token) return
  const input = $("#input")
  const value = input.value
  const token = `@${path}`
  const start = prompt.token.start
  const end = prompt.token.end
  input.value = `${value.slice(0, start)}${token} ${value.slice(end)}`
  const caret = start + token.length + 1
  input.setSelectionRange(caret, caret)
  const directory = currentSession()?.location?.directory || state.recentDirs[0] || ""
  const absolute = path.startsWith("/") ? path : `${directory}/${path}`.replace(/\/+/g, "/")
  const parts = path.split("/").filter(Boolean)
  const name = parts[parts.length - 1] || path
  if (!state.mentions.some((mention) => mention.path === path)) {
    state.mentions.push({ path, uri: `file://${absolute}`, name })
  }
  closePromptMenu()
  input.focus()
  autoGrow()
}

function syncSkillMentions() {
  const text = $("#input").value
  const next = state.skillMentions.filter((skill) => text.includes(`@${skill.id}`))
  if (next.length === state.skillMentions.length) return
  state.skillMentions = next
  renderAttachments()
}

function insertSkillMention(id, name) {  const prompt = state.prompt
  const input = $("#input")
  const token = `@${id}`
  const value = input.value
  if (prompt.token) {
    const start = prompt.token.start
    const end = prompt.token.end
    input.value = `${value.slice(0, start)}${token} ${value.slice(end)}`
    const caret = start + token.length + 1
    input.setSelectionRange(caret, caret)
  } else {
    const caret = input.selectionStart ?? value.length
    const before = value.slice(0, caret)
    const after = value.slice(caret)
    const prefix = before && !/\s$/.test(before) ? " " : ""
    input.value = `${before}${prefix}${token} ${after}`
    const next = caret + prefix.length + token.length + 1
    input.setSelectionRange(next, next)
  }
  if (!state.skillMentions.some((skill) => skill.id === id)) {
    state.skillMentions.push({ id, name: name || id })
  }
  closePromptMenu()
  input.focus()
  autoGrow()
  renderAttachments()
}

function selectPrompt() {
  const prompt = state.prompt
  const item = prompt.items[prompt.index]
  if (!item) return
  if (item.kind === "file") {
    insertMention(item.path)
    return
  }
  if (item.kind === "skill") {
    insertSkillMention(item.id, item.name)
    return
  }
  closePromptMenu()
  if (item.local) {
    runLocalCommand(item.name)
    return
  }
  insertCommand(item.name)
}

async function runServerCommand(name, text) {
  if (!state.currentId) {
    try {
      await createSession()
    } catch (error) {
      toast(error.message, "error")
      return
    }
  }
  try {
    await api(`/api/session/${state.currentId}/command`, {
      method: "POST",
      body: JSON.stringify({ name, text }),
    })
    setBusy(true)
    scheduleReload(200)
  } catch (error) {
    toast(error.message, "error")
  }
}

function collectMentions(text) {
  const files = []
  const seen = new Set()
  for (const mention of state.mentions) {
    if (seen.has(mention.path)) continue
    const token = `@${mention.path}`
    const start = text.indexOf(token)
    if (start === -1) continue
    seen.add(mention.path)
    files.push({
      uri: mention.uri,
      name: mention.name,
      mention: { start, end: start + token.length, text: token },
    })
  }
  return files
}

function collectSkillMentions(text) {
  const skills = []
  for (const skill of state.skillMentions) {
    const token = `@${skill.id}`
    const start = text.indexOf(token)
    if (start === -1) continue
    skills.push({ id: skill.id, mention: { start, end: start + token.length, text: token } })
  }
  return skills
}

function submitPrompt() {
  const input = $("#input")
  const text = input.value.trim()
  if (!text) return
  if (text.startsWith("/")) {
    const match = text.match(/^\/([^\s]+)(?:\s+([\s\S]*))?$/)
    if (!match) {
      toast("Unknown command", "error")
      return
    }
    const name = match[1]
    const args = match[2] || ""
    if (runLocalCommand(name)) {
      closePromptMenu()
      if (name !== "clear") {
        input.value = ""
        autoGrow()
      }
      return
    }
    if (state.commands.some((command) => command.name === name)) {
      input.value = ""
      autoGrow()
      runServerCommand(name, args)
      return
    }
    toast(`Unknown command: /${name}`, "error")
    return
  }
  send()
}

/* --------------------------------- shortcuts -------------------------------- */

const HOTKEYS = [
  { combo: "Ctrl P", action: "Open the keyboard shortcuts", group: "general" },
  { combo: "Alt K", action: "Focus the session search", group: "general" },
  { combo: "Alt N", action: "Create a new session", group: "session" },
  { combo: "Alt R", action: "Rename the current session", group: "session" },
  { combo: "Alt Shift D", action: "Delete the current session", group: "session" },
  { combo: "Ctrl B", action: "Send blocking tools to the background", group: "session" },
  { combo: "Ctrl M", action: "Select the model", group: "model" },
  { combo: "Alt E", action: "Cycle the effort level", group: "model" },
  { combo: "Alt A", action: "Cycle the agent", group: "model" },
  { combo: "Alt D", action: "Show the changed files", group: "session" },
  { combo: "Alt S", action: "Attach a skill to the prompt", group: "prompt" },
  { combo: "Enter", action: "Send the prompt", group: "prompt" },
  { combo: "Shift Enter", action: "New line", group: "prompt" },
  { combo: "/", action: "List commands", group: "prompt" },
  { combo: "@", action: "Mention a file", group: "prompt" },
  { combo: "Up / Down", action: "Move in a menu", group: "prompt" },
  { combo: "Tab", action: "Complete a menu item", group: "prompt" },
  { combo: "Esc", action: "Close a menu or dialog", group: "general" },
]

function renderKeys() {
  const query = $("#keys-search").value.trim().toLowerCase()
  const list = $("#keys-list")
  const rows = HOTKEYS.filter(
    (item) =>
      !query ||
      item.combo.toLowerCase().includes(query) ||
      item.action.toLowerCase().includes(query) ||
      item.group.toLowerCase().includes(query),
  )
  if (!rows.length) {
    list.innerHTML = `<div class="keys-empty">no shortcuts</div>`
    return
  }
  list.innerHTML = rows
    .map(
      (item) => `<div class="key-row">
        <span class="key-combo"><kbd>${esc(item.combo)}</kbd></span>
        <span class="key-action">${esc(item.action)}</span>
      </div>`,
    )
    .join("")
}

function openKeys() {
  $("#keys-search").value = ""
  renderKeys()
  $("#keys-wrap").hidden = false
  $("#keys-search").focus()
}

function closeKeys() {
  $("#keys-wrap").hidden = true
}

function toggleKeys() {
  if ($("#keys-wrap").hidden) openKeys()
  else closeKeys()
}

function renderSkillPicker() {
  const query = $("#skills-search").value.trim().toLowerCase()
  const list = $("#skills-list")
  const skills = state.skills.filter(
    (skill) =>
      !query ||
      skill.id.toLowerCase().includes(query) ||
      skill.name.toLowerCase().includes(query) ||
      skill.description.toLowerCase().includes(query),
  )
  if (!skills.length) {
    list.innerHTML = `<div class="keys-empty">no skills</div>`
    return
  }
  list.innerHTML = skills
    .map(
      (skill) => `<button class="skill-row" data-skill-id="${esc(skill.id)}" data-skill-name="${esc(skill.name)}">
        <span class="skill-name">${esc(skill.name)}<span class="skill-id">@${esc(skill.id)}</span></span>
        <span class="skill-desc">${esc(skill.description || "")}</span>
        ${skill.autoinvoke ? "" : `<span class="skill-tag">manual</span>`}
      </button>`,
    )
    .join("")
}

function openSkills() {
  $("#skills-search").value = ""
  renderSkillPicker()
  $("#skills-wrap").hidden = false
  $("#skills-search").focus()
  loadSkills(currentSession()?.location?.directory || state.recentDirs[0]).then(renderSkillPicker)
}

function closeSkills() {
  $("#skills-wrap").hidden = true
}

function toggleSkills() {
  if ($("#skills-wrap").hidden) openSkills()
  else closeSkills()
}

function focusSessionSearch() {
  if (window.innerWidth <= 820) setSidebar(true)
  const search = $("#session-search")
  search.focus()
  search.select()
}

function cycleEffort() {
  const model = currentModel()
  if (!model) return
  const options = effortOptions(modelVariants(model).map((variant) => variant.id))
  if (!options.length) return
  const active = model.variant || "default"
  const index = options.indexOf(active)
  selectEffort(options[(index + 1) % options.length])
}

/* --------------------------------- composer -------------------------------- */

function autoGrow() {
  const input = $("#input")
  input.style.height = "auto"
  input.style.height = `${Math.min(input.scrollHeight, 240)}px`
  $("#send").disabled = !input.value.trim() && state.attachments.length === 0
}

function renderAttachments() {
  const images = state.attachments
    .map(
      (file, index) =>
        `<div class="attachment"><img src="${file.uri}" alt="${esc(
          file.name,
        )}" /><button data-drop="${index}" title="Remove">×</button></div>`,
    )
    .join("")
  const skills = state.skillMentions
    .map(
      (skill, index) =>
        `<div class="skill-chip"><span>skill: ${esc(
          skill.name,
        )}</span><button data-remove-skill="${index}" title="Remove">×</button></div>`,
    )
    .join("")
  $("#attachments").innerHTML = images + skills
}

function addFiles(files) {
  for (const file of files) {
    if (!file.type.startsWith("image/")) {
      toast(`${file.name}: only images are supported`, "error")
      continue
    }
    if (file.size > 10 * 1024 * 1024) {
      toast(`${file.name}: file is larger than 10 MB`, "error")
      continue
    }
    const reader = new FileReader()
    reader.onload = () => {
      state.attachments.push({ uri: reader.result, name: file.name, mime: file.type })
      renderAttachments()
      autoGrow()
    }
    reader.readAsDataURL(file)
  }
}

async function createSession() {
  if (state.query) clearSearch()
  const current = state.sessions.find((item) => item.id === state.currentId)
  const directory = current?.location?.directory || state.recentDirs[0] || null
  const model = current?.model || state.lastModel || null
  const create = async (withLocation) => {
    const body = {}
    if (withLocation && directory) body.location = { directory }
    if (model) body.model = model
    return api("/api/session", { method: "POST", body: JSON.stringify(body) })
  }
  let response
  try {
    response = await create(true)
  } catch (error) {
    if (!directory) throw error
    toast(`Directory ${directory} is not available. Using the default directory.`, "error")
    response = await create(false)
  }
  const session = response.data || response
  if (!session?.id) throw new Error("session was not created")
  if (session.location?.directory) rememberDir(session.location.directory)
  if (model) rememberModel(model)
  await loadSessions(false)
  await selectSession(session.id)
  return session.id
}

async function send() {
  const input = $("#input")
  const text = input.value.trim()
  const mentioned = collectMentions(text)
  const skillMentions = collectSkillMentions(text)
  if (!text && state.attachments.length === 0 && mentioned.length === 0) return
  $("#send").disabled = true
  try {
    if (!state.currentId) await createSession()
    const payload = { text }
    const files = [
      ...state.attachments.map((file) => ({ uri: file.uri, name: file.name })),
      ...mentioned,
    ]
    if (files.length) payload.files = files
    if (skillMentions.length) payload.skills = skillMentions
    await api(`/api/session/${state.currentId}/prompt`, {
      method: "POST",
      body: JSON.stringify(payload),
    })
    const session = state.sessions.find((item) => item.id === state.currentId)
    if (session?.location?.directory) rememberDir(session.location.directory)
    const model = currentModel()
    if (model) rememberModel(model)
    input.value = ""
    state.attachments = []
    state.mentions = []
    state.skillMentions = []
    closePromptMenu()
    renderAttachments()
    autoGrow()
    setBusy(true)
    scheduleReload(200)
  } catch (error) {
    toast(error.message, "error")
  } finally {
    autoGrow()
  }
}

/* ---------------------------------- models --------------------------------- */

function renderModelMenu() {
  const list = $("#model-list")
  const query = $("#model-search").value.trim().toLowerCase()
  const current = currentModel()
  const models = state.modelList.filter((model) => {
    if (!query) return true
    return [model.name, model.id, model.providerID].some((value) =>
      String(value || "").toLowerCase().includes(query),
    )
  })
  if (!models.length) {
    list.innerHTML = `<div class="model-empty">no models</div>`
    return
  }
  list.innerHTML = models
    .map((model) => {
      const active = current?.providerID === model.providerID && current?.id === model.id
      return `<button class="model-item ${active ? "current" : ""}" data-provider="${esc(
        model.providerID,
      )}" data-id="${esc(model.id)}">
        <span class="model-check">${active ? "✓" : ""}</span>
        <span class="model-name">${esc(model.name || model.id)}</span>
        <span class="model-provider">${esc(model.providerID)}</span>
      </button>`
    })
    .join("")
}

function openModelMenu() {
  if (!state.currentId) return
  closeEffortMenu()
  $("#model-search").value = ""
  renderModelMenu()
  $("#model-menu").hidden = false
  $("#model-search").focus()
}

function closeModelMenu() {
  $("#model-menu").hidden = true
}

function toggleModelMenu() {
  if ($("#model-menu").hidden) openModelMenu()
  else closeModelMenu()
}

async function selectModel(providerID, id) {
  if (!state.currentId) return
  const model = state.modelList.find((item) => item.providerID === providerID && item.id === id)
  if (!model) return
  const current = currentModel()
  if (current?.providerID === providerID && current?.id === id) {
    closeModelMenu()
    return
  }
  const ref = { id, providerID }
  if (current?.variant && model.variants?.some((variant) => variant.id === current.variant)) {
    ref.variant = current.variant
  }
  try {
    await api(`/api/session/${state.currentId}/model`, {
      method: "POST",
      body: JSON.stringify({ model: ref }),
    })
    const session = state.sessions.find((item) => item.id === state.currentId)
    if (session) session.model = ref
    rememberModel(ref)
    updateHeader()
    updateStatus()
    closeModelMenu()
    toast(`Model: ${model.name || id}`)
  } catch (error) {
    toast(error.message, "error")
  }
}

function renderEffortMenu() {
  const model = currentModel()
  const menu = $("#effort-menu")
  if (!model) {
    menu.hidden = true
    return
  }
  const active = model.variant || "default"
  menu.innerHTML = effortOptions(modelVariants(model).map((variant) => variant.id))
    .map(
      (id) => `<button class="effort-item ${id === active ? "current" : ""}" data-effort="${esc(id)}">
        <span class="effort-check">${id === active ? "✓" : ""}</span>
        <span>${esc(effortLabel(id))}</span>
      </button>`,
    )
    .join("")
}

function openEffortMenu() {
  const model = currentModel()
  if (!model || !modelVariants(model).length) return
  closeModelMenu()
  renderEffortMenu()
  $("#effort-menu").hidden = false
}

function closeEffortMenu() {
  $("#effort-menu").hidden = true
}

function toggleEffortMenu() {
  if ($("#effort-menu").hidden) openEffortMenu()
  else closeEffortMenu()
}

async function selectEffort(variant) {
  if (!state.currentId) return
  const current = currentModel()
  if (!current) return
  if ((current.variant || "default") === variant) {
    closeEffortMenu()
    return
  }
  const ref = { id: current.id, providerID: current.providerID, variant }
  try {
    await api(`/api/session/${state.currentId}/model`, {
      method: "POST",
      body: JSON.stringify({ model: ref }),
    })
    const session = state.sessions.find((item) => item.id === state.currentId)
    if (session) session.model = ref
    rememberModel(ref)
    updateHeader()
    closeEffortMenu()
    toast(`Effort: ${effortLabel(variant)}`)
  } catch (error) {
    toast(error.message, "error")
  }
}

/* ---------------------------------- agents --------------------------------- */

function currentAgent() {
  const session = currentSession()
  if (session?.agent) return session.agent
  const last = [...state.messages].reverse().find((message) => message.type === "assistant" && message.agent)
  return last?.agent || state.agents[0]?.id || "build"
}

function renderAgentMenu() {
  const active = currentAgent()
  $("#agent-menu").innerHTML = state.agents
    .map(
      (agent) => `<button class="effort-item ${agent.id === active ? "current" : ""}" data-agent="${esc(
        agent.id,
      )}" title="${esc(agent.description || "")}">
        <span class="effort-check">${agent.id === active ? "✓" : ""}</span>
        <span>${esc(agent.name || titleCase(agent.id))}</span>
      </button>`,
    )
    .join("")
}

function openAgentMenu() {
  if (!state.currentId || !state.agents.length) return
  closeModelMenu()
  closeEffortMenu()
  renderAgentMenu()
  $("#agent-menu").hidden = false
}

function closeAgentMenu() {
  $("#agent-menu").hidden = true
}

function toggleAgentMenu() {
  if ($("#agent-menu").hidden) openAgentMenu()
  else closeAgentMenu()
}

function cycleAgent() {
  if (!state.agents.length) return
  const index = state.agents.findIndex((agent) => agent.id === currentAgent())
  selectAgent(state.agents[(index + 1) % state.agents.length].id)
}

async function selectAgent(agentID) {
  if (!state.currentId) return
  if (currentAgent() === agentID) {
    closeAgentMenu()
    return
  }
  try {
    await api(`/api/session/${state.currentId}/agent`, {
      method: "POST",
      body: JSON.stringify({ agent: agentID }),
    })
    const session = currentSession()
    if (session) session.agent = agentID
    closeAgentMenu()
    updateHeader()
    const agent = state.agents.find((item) => item.id === agentID)
    toast(`Agent: ${agent?.name || titleCase(agentID)}`)
  } catch (error) {
    toast(error.message, "error")
  }
}

/* ------------------------------- fork, compact ------------------------------ */

async function forkSession(sessionID, before = null) {
  if (!sessionID) return
  try {
    const body = await api(`/api/session/${sessionID}/fork`, {
      method: "POST",
      body: JSON.stringify(before ? { before } : {}),
    })
    const session = body.data || body
    if (!session?.id) throw new Error("session was not forked")
    const prompt = before ? messageById(before) : null
    await loadSessions(false)
    if (!state.sessions.some((item) => item.id === session.id)) state.sessions.unshift(session)
    await selectSession(session.id)
    if (prompt?.text) {
      const input = $("#input")
      input.value = prompt.text
      autoGrow()
      input.focus()
    }
    toast("Session forked")
  } catch (error) {
    toast(error.message, "error")
  }
}

async function compactSession(sessionID) {
  if (!sessionID) return
  try {
    await api(`/api/session/${sessionID}/compact`, { method: "POST", body: JSON.stringify({}) })
    toast("Compaction queued")
    if (sessionID === state.currentId) scheduleReload(300)
  } catch (error) {
    toast(error.message, "error")
  }
}

/* ----------------------------------- diff ---------------------------------- */

function patchHtml(patch) {
  return patch
    .split("\n")
    .filter((line) => !/^(diff --git|index |--- |\+\+\+ |===)/.test(line))
    .map((line) => {
      const kind = line.startsWith("@@")
        ? "hunk"
        : line.startsWith("+")
          ? "add"
          : line.startsWith("-")
            ? "del"
            : ""
      return `<div class="diff-line ${kind}">${esc(line) || " "}</div>`
    })
    .join("")
}

async function openDiff() {
  const sessionID = state.currentId
  if (!sessionID) return
  closeAgentMenu()
  $("#diff-wrap").hidden = false
  $("#diff-summary").textContent = ""
  const list = $("#diff-list")
  list.innerHTML = `<div class="keys-empty">loading…</div>`
  try {
    const [first, last] = await Promise.all([
      api(`/api/session/${sessionID}/message?type=user&order=asc&limit=1`),
      api(`/api/session/${sessionID}/message?type=user&order=desc&limit=1`),
    ])
    const from = first.data?.[0]?.id
    const to = last.data?.[0]?.id
    if (!from) {
      list.innerHTML = `<div class="keys-empty">no changes</div>`
      return
    }
    const params = new URLSearchParams({ from, context: "3" })
    if (to && to !== from) params.set("to", to)
    const body = await api(`/api/session/${sessionID}/diff?${params}`)
    if (state.currentId !== sessionID || $("#diff-wrap").hidden) return
    const files = body.data || []
    if (!files.length) {
      list.innerHTML = `<div class="keys-empty">no changes</div>`
      return
    }
    const adds = files.reduce((sum, file) => sum + (file.additions || 0), 0)
    const dels = files.reduce((sum, file) => sum + (file.deletions || 0), 0)
    $("#diff-summary").textContent = `${files.length} file${files.length === 1 ? "" : "s"} · +${adds} −${dels}`
    list.innerHTML = files
      .map(
        (file) => `<details class="diff-file" ${files.length <= 3 ? "open" : ""}>
          <summary>
            <span class="diff-status ${esc(file.status)}">${esc(file.status[0].toUpperCase())}</span>
            <span class="diff-name">${esc(file.file)}</span>
            <span class="diff-count"><span class="add">+${file.additions}</span> <span class="del">−${file.deletions}</span></span>
          </summary>
          <div class="diff-patch">${patchHtml(file.patch || "")}${
            file.more ? `<div class="diff-line hunk">… patch truncated</div>` : ""
          }</div>
        </details>`,
      )
      .join("")
  } catch (error) {
    list.innerHTML = `<div class="keys-empty">${esc(error.message)}</div>`
  }
}

function closeDiff() {
  $("#diff-wrap").hidden = true
}

/* ----------------------------------- mcp ----------------------------------- */

function renderMcp() {
  const button = $("#mcp-btn")
  if (!state.mcp.length) {
    button.hidden = true
    $("#mcp-menu").hidden = true
    return
  }
  const connected = state.mcp.filter((server) => server.status?.status === "connected").length
  const failed = state.mcp.some((server) => ["failed", "needs_auth"].includes(server.status?.status))
  button.textContent = `mcp ${connected}/${state.mcp.length}`
  button.className = `mcp-btn${failed ? " bad" : connected === state.mcp.length ? " ok" : ""}`
  button.hidden = false
  $("#mcp-menu").innerHTML = state.mcp
    .map((server) => {
      const status = server.status?.status || "unknown"
      return `<div class="mcp-row">
        <span class="mcp-dot ${esc(status)}"></span>
        <span class="mcp-name">${esc(server.title || server.name)}</span>
        <span class="mcp-status">${esc(status.replace("_", " "))}</span>
        ${server.status?.error ? `<div class="mcp-error">${esc(server.status.error)}</div>` : ""}
      </div>`
    })
    .join("")
}

function openMcpMenu() {
  if (!state.mcp.length) {
    toast("No MCP servers")
    return
  }
  if (window.innerWidth <= 820) setSidebar(true)
  $("#mcp-menu").hidden = false
}

/* ------------------------------ session actions ----------------------------- */

let sessionMenuTarget = null
let dialogMode = null
let dialogSessionID = null

function openSessionMenu(sessionID, anchor) {
  sessionMenuTarget = sessionID
  const menu = $("#session-menu")
  const rect = anchor.getBoundingClientRect()
  menu.style.top = `${Math.min(Math.round(rect.bottom + 4), window.innerHeight - 150)}px`
  menu.style.right = `${Math.max(8, Math.round(window.innerWidth - rect.right))}px`
  menu.hidden = false
}

function closeSessionMenu() {
  sessionMenuTarget = null
  $("#session-menu").hidden = true
}

function openSessionDialog(mode, sessionID) {
  const session = state.sessions.find((item) => item.id === sessionID)
  if (!session) return
  dialogMode = mode
  dialogSessionID = sessionID
  $("#session-dialog").hidden = false
  $("#dialog-title").textContent = mode === "rename" ? "rename session" : "delete session"
  const input = $("#dialog-input")
  const text = $("#dialog-text")
  const confirm = $("#dialog-confirm")
  if (mode === "rename") {
    input.hidden = false
    text.hidden = true
    input.value = session.title || ""
    confirm.textContent = "save"
    confirm.classList.remove("danger")
    input.focus()
    input.select()
  } else {
    input.hidden = true
    text.hidden = false
    text.textContent = `Delete "${session.title || "untitled"}"? This cannot be undone.`
    confirm.textContent = "delete"
    confirm.classList.add("danger")
  }
}

function closeSessionDialog() {
  dialogMode = null
  dialogSessionID = null
  $("#session-dialog").hidden = true
}

async function applySessionDialog() {
  if (!dialogMode || !dialogSessionID) return
  const mode = dialogMode
  const sessionID = dialogSessionID
  if (mode === "rename") {
    const title = $("#dialog-input").value.trim()
    if (!title) {
      $("#dialog-input").focus()
      return
    }
    try {
      await api(`/api/session/${sessionID}`, { method: "PATCH", body: JSON.stringify({ title }) })
      const session = state.sessions.find((item) => item.id === sessionID)
      if (session) session.title = title
      const result = state.searchResults?.find((item) => item.id === sessionID)
      if (result) result.title = title
      closeSessionDialog()
      renderSessions()
      updateHeader()
      toast("Session renamed")
    } catch (error) {
      toast(error.message, "error")
    }
    return
  }
  try {
    await api(`/api/session/${sessionID}`, { method: "DELETE" })
    state.sessions = state.sessions.filter((item) => item.id !== sessionID)
    state.searchResults = state.searchResults?.filter((item) => item.id !== sessionID) ?? null
    closeSessionDialog()
    if (state.currentId === sessionID) {
      state.currentId = null
      state.messages = []
      localStorage.removeItem("ocweb.session")
      if (state.sessions.length) {
        await loadSessions(true)
      } else {
        renderTimeline()
        renderSessions()
        updateHeader()
        updateStatus()
      }
    } else {
      renderSessions()
    }
    toast("Session deleted")
  } catch (error) {
    toast(error.message, "error")
  }
}

/* ---------------------------------- wiring --------------------------------- */

const RECENT_DIRS_KEY = "ocweb.dirs"
const RECENT_DIRS_LIMIT = 10
const LAST_MODEL_KEY = "ocweb.model"
const COLLAPSED_KEY = "ocweb.collapsed"

function loadCollapsedSessions() {
  try {
    const parsed = JSON.parse(localStorage.getItem(COLLAPSED_KEY) || "[]")
    if (Array.isArray(parsed)) {
      state.collapsedSessions = new Set(parsed.filter((value) => typeof value === "string"))
    }
  } catch {
    state.collapsedSessions = new Set()
  }
}

function persistCollapsedSessions() {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...state.collapsedSessions]))
  } catch {
    /* ignore */
  }
}

function toggleSessionGroup(sessionID) {
  if (state.collapsedSessions.has(sessionID)) state.collapsedSessions.delete(sessionID)
  else state.collapsedSessions.add(sessionID)
  persistCollapsedSessions()
  renderSessions()
}

function toggleOlderSessions() {
  state.olderOpen = !state.olderOpen
  renderSessions()
}

function loadLastModel() {
  try {
    const parsed = JSON.parse(localStorage.getItem(LAST_MODEL_KEY) || "null")
    if (parsed?.id && parsed?.providerID) return parsed
  } catch {
    /* ignore */
  }
  return null
}

function rememberModel(model) {
  if (!model?.id || !model?.providerID) return
  const ref = { id: model.id, providerID: model.providerID }
  if (model.variant) ref.variant = model.variant
  state.lastModel = ref
  try {
    localStorage.setItem(LAST_MODEL_KEY, JSON.stringify(ref))
  } catch {
    /* ignore */
  }
}

function loadRecentDirs() {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_DIRS_KEY) || "[]")
    if (Array.isArray(parsed)) {
      state.recentDirs = parsed
        .filter((value) => typeof value === "string" && value.startsWith("/"))
        .slice(0, RECENT_DIRS_LIMIT)
    }
  } catch {
    state.recentDirs = []
  }
}

function persistRecentDirs() {
  try {
    localStorage.setItem(RECENT_DIRS_KEY, JSON.stringify(state.recentDirs))
  } catch {
    /* ignore */
  }
}

function rememberDir(directory) {
  const next = addRecentDir(directory, state.recentDirs, RECENT_DIRS_LIMIT)
  if (next === state.recentDirs) return
  state.recentDirs = next
  persistRecentDirs()
}

function seedRecentDirs(sessions) {
  if (state.recentDirs.length) return
  const dirs = []
  for (const session of sessions) {
    const directory = session.location?.directory
    if (directory && directory.startsWith("/") && !dirs.includes(directory)) dirs.push(directory)
    if (dirs.length >= RECENT_DIRS_LIMIT) break
  }
  if (!dirs.length) return
  state.recentDirs = dirs
  persistRecentDirs()
}

function renderDirMenu() {
  const menu = $("#dir-menu")
  const list = $("#dir-list")
  const current = state.sessions.find((item) => item.id === state.currentId)?.location?.directory
  const dirs = state.recentDirs.filter((directory) => directory !== current)
  if (!dirs.length) {
    menu.hidden = true
    return
  }
  list.innerHTML = dirs
    .map((directory) => {
      const parts = directory.split("/").filter(Boolean)
      const name = parts[parts.length - 1] || directory
      return `<button class="dir-item" data-dir="${esc(directory)}" title="${esc(directory)}">
        <span class="dir-item-name">${esc(name)}</span>
        <span class="dir-item-path">${esc(directory)}</span>
      </button>`
    })
    .join("")
  menu.hidden = false
}

let dirEditing = false
let dirBusy = false

function startDirEdit() {
  if (!state.currentId || dirBusy) return
  const session = state.sessions.find((item) => item.id === state.currentId)
  const input = $("#dir-input")
  input.value = session?.location?.directory || ""
  input.hidden = false
  $("#session-dir").hidden = true
  dirEditing = true
  input.focus()
  input.select()
  renderDirMenu()
}

function stopDirEdit() {
  if (!dirEditing) return
  dirEditing = false
  $("#dir-input").hidden = true
  $("#session-dir").hidden = false
  $("#dir-menu").hidden = true
}

async function applyDirEdit() {
  if (!dirEditing || dirBusy) return
  const input = $("#dir-input")
  const directory = input.value.trim()
  const session = state.sessions.find((item) => item.id === state.currentId)
  if (!state.currentId || !directory) return stopDirEdit()
  if (directory === session?.location?.directory) return stopDirEdit()
  if (!directory.startsWith("/")) {
    toast("Use an absolute path", "error")
    input.focus()
    return
  }
  dirBusy = true
  input.disabled = true
  try {
    await api(`/api/session/${state.currentId}/move`, {
      method: "POST",
      body: JSON.stringify({ directory }),
    })
    stopDirEdit()
    rememberDir(directory)
    await loadSessions(false)
    await Promise.all([loadCommands(directory), loadSkills(directory)])
    updateHeader()
    scheduleReload(120)
    toast(`Working directory: ${directory}`)
  } catch (error) {
    toast(error.message, "error")
    input.focus()
  } finally {
    dirBusy = false
    input.disabled = false
  }
}

function setSidebar(open) {
  $("#sidebar").classList.toggle("open", open)
  $("#scrim").hidden = !open
}

function wire() {
  $("#session-list").addEventListener("click", (event) => {
    if (state.editRunning) return
    if (event.target.closest("[data-older]")) {
      event.stopPropagation()
      toggleOlderSessions()
      return
    }
    const fold = event.target.closest("[data-fold]")
    if (fold) {
      event.stopPropagation()
      toggleSessionGroup(fold.dataset.fold)
      return
    }
    const more = event.target.closest("[data-more]")
    if (more) {
      event.stopPropagation()
      if (sessionMenuTarget === more.dataset.more && !$("#session-menu").hidden) closeSessionMenu()
      else openSessionMenu(more.dataset.more, more)
      return
    }
    const row = event.target.closest("[data-session]")
    if (!row) return
    closeSessionMenu()
    selectSession(row.dataset.session)
    setSidebar(false)
  })

  $("#new-session").addEventListener("click", () => createSession().catch((error) => toast(error.message, "error")))
  $("#toggle-sidebar").addEventListener("click", () => setSidebar(!$("#sidebar").classList.contains("open")))
  $("#scrim").addEventListener("click", () => setSidebar(false))

  const search = $("#session-search")
  search.addEventListener("input", (event) => setQuery(event.target.value.trim()))
  search.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault()
      clearSearch()
    }
    if (event.key === "Enter") {
      const first = document.querySelector("#session-list [data-session]")
      if (first) {
        event.preventDefault()
        first.click()
      }
    }
  })
  $("#search-clear").addEventListener("click", clearSearch)

  $("#session-dir").addEventListener("click", startDirEdit)
  $("#dir-input").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault()
      applyDirEdit()
    }
    if (event.key === "Escape") {
      event.preventDefault()
      stopDirEdit()
      $("#session-dir").focus()
    }
  })
  $("#dir-input").addEventListener("blur", () => {
    if (!dirBusy) stopDirEdit()
  })

  $("#dir-menu").addEventListener("mousedown", (event) => event.preventDefault())
  $("#dir-list").addEventListener("click", (event) => {
    const item = event.target.closest("[data-dir]")
    if (!item) return
    $("#dir-input").value = item.dataset.dir
    applyDirEdit()
  })
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".dir-wrap")) stopDirEdit()
  })

  $("#model-pill").addEventListener("click", (event) => {
    event.stopPropagation()
    toggleModelMenu()
  })
  $("#model-search").addEventListener("input", renderModelMenu)
  $("#model-search").addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeModelMenu()
    if (event.key === "Enter") {
      const first = document.querySelector("#model-list [data-id]")
      if (first) first.click()
    }
  })
  $("#model-list").addEventListener("click", (event) => {
    const item = event.target.closest("[data-id]")
    if (item) selectModel(item.dataset.provider, item.dataset.id)
  })
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".model-wrap")) closeModelMenu()
  })

  $("#effort-pill").addEventListener("click", (event) => {
    event.stopPropagation()
    toggleEffortMenu()
  })
  $("#effort-menu").addEventListener("click", (event) => {
    const item = event.target.closest("[data-effort]")
    if (item) selectEffort(item.dataset.effort)
  })
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".effort-wrap")) closeEffortMenu()
  })

  $("#agent-pill").addEventListener("click", (event) => {
    event.stopPropagation()
    toggleAgentMenu()
  })
  $("#agent-menu").addEventListener("click", (event) => {
    const item = event.target.closest("[data-agent]")
    if (item) selectAgent(item.dataset.agent)
  })
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".agent-wrap")) closeAgentMenu()
  })

  $("#changes-pill").addEventListener("click", openDiff)
  $("#diff-wrap").addEventListener("click", (event) => {
    if (event.target === $("#diff-wrap")) closeDiff()
  })

  $("#mcp-btn").addEventListener("click", (event) => {
    event.stopPropagation()
    $("#mcp-menu").hidden = !$("#mcp-menu").hidden
  })
  document.addEventListener("click", (event) => {
    if (!event.target.closest("#mcp-menu") && !event.target.closest("#mcp-btn")) $("#mcp-menu").hidden = true
  })

  $("#todos").addEventListener("click", (event) => {
    if (!event.target.closest("[data-todos-toggle]")) return
    state.todosOpen = !state.todosOpen
    renderTodos()
  })

  $("#session-menu").addEventListener("click", (event) => {
    const action = event.target.closest("[data-action]")
    if (!action) return
    const sessionID = sessionMenuTarget
    closeSessionMenu()
    if (!sessionID) return
    if (action.dataset.action === "fork") forkSession(sessionID)
    else if (action.dataset.action === "compact") compactSession(sessionID)
    else openSessionDialog(action.dataset.action, sessionID)
  })

  $("#session-list").addEventListener("scroll", closeSessionMenu)

  document.addEventListener("click", (event) => {
    if (!event.target.closest("#session-menu") && !event.target.closest("[data-more]")) closeSessionMenu()
  })

  $("#dialog-cancel").addEventListener("click", closeSessionDialog)
  $("#dialog-confirm").addEventListener("click", applySessionDialog)
  $("#session-dialog").addEventListener("click", (event) => {
    if (event.target === $("#session-dialog")) closeSessionDialog()
  })
  $("#dialog-input").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault()
      applySessionDialog()
    }
    if (event.key === "Escape") {
      event.preventDefault()
      closeSessionDialog()
    }
  })

  $("#send").addEventListener("click", submitPrompt)
  $("#stop").addEventListener("click", stopSession)
  $("#background").addEventListener("click", sendToBackground)

  const input = $("#input")
  input.addEventListener("input", () => {
    autoGrow()
    syncSkillMentions()
    detectPrompt()
  })
  input.addEventListener("keyup", (event) => {
    if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) detectPrompt()
  })
  input.addEventListener("click", detectPrompt)
  input.addEventListener("keydown", (event) => {
    if (state.prompt.mode) {
      if (event.key === "ArrowDown") {
        event.preventDefault()
        movePrompt(1)
        return
      }
      if (event.key === "ArrowUp") {
        event.preventDefault()
        movePrompt(-1)
        return
      }
      if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
        event.preventDefault()
        selectPrompt()
        return
      }
      if (event.key === "Escape") {
        event.preventDefault()
        closePromptMenu()
        return
      }
    }
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      submitPrompt()
    }
  })

  $("#prompt-menu-list").addEventListener("click", (event) => {
    const item = event.target.closest("[data-index]")
    if (!item) return
    state.prompt.index = Number(item.dataset.index)
    selectPrompt()
  })
  $("#prompt-menu-list").addEventListener("mousemove", (event) => {
    const item = event.target.closest("[data-index]")
    if (!item) return
    const index = Number(item.dataset.index)
    if (state.prompt.index === index) return
    state.prompt.index = index
    document.querySelectorAll("#prompt-menu-list [data-index]").forEach((node, position) => {
      node.classList.toggle("active", position === index)
    })
  })

  $("#attach").addEventListener("click", () => $("#file").click())
  $("#file").addEventListener("change", (event) => {
    addFiles(event.target.files)
    event.target.value = ""
  })

  $("#attachments").addEventListener("click", (event) => {
    const skill = event.target.closest("[data-remove-skill]")
    if (skill) {
      const index = Number(skill.dataset.removeSkill)
      const mention = state.skillMentions[index]
      state.skillMentions.splice(index, 1)
      if (mention) {
        const input = $("#input")
        const token = `@${mention.id}`
        const at = input.value.indexOf(token)
        if (at !== -1) {
          let end = at + token.length
          if (input.value[end] === " ") end += 1
          input.value = input.value.slice(0, at) + input.value.slice(end)
          const caret = Math.min(at, input.value.length)
          input.setSelectionRange(caret, caret)
        }
      }
      renderAttachments()
      autoGrow()
      return
    }
    const remove = event.target.closest("[data-drop]")
    if (!remove) return
    state.attachments.splice(Number(remove.dataset.drop), 1)
    renderAttachments()
    autoGrow()
  })

  document.addEventListener("paste", (event) => {
    if (event.target !== input) return
    const files = [...(event.clipboardData?.files || [])]
    if (!files.length) return
    event.preventDefault()
    addFiles(files)
  })

  const composer = $("#composer")
  composer.addEventListener("dragover", (event) => event.preventDefault())
  composer.addEventListener("drop", (event) => {
    event.preventDefault()
    addFiles([...event.dataTransfer.files])
  })

  $("#perm-wrap").addEventListener("click", (event) => {
    const button = event.target.closest("[data-decision]")
    if (button) replyPermission(button.dataset.decision)
  })

  $("#form-fields").addEventListener("change", (event) => {
    const input = event.target
    if (input.dataset.multi) {
      const key = input.dataset.multi
      const values = new Set(state.formAnswers[key] || [])
      if (input.checked) values.add(input.value)
      else values.delete(input.value)
      state.formAnswers[key] = [...values]
      return
    }
    if (input.type === "radio") {
      state.formAnswers[input.dataset.key] = input.value
      return
    }
    if (input.type === "checkbox") {
      state.formAnswers[input.dataset.key] = input.checked
    }
  })
  $("#form-fields").addEventListener("input", (event) => {
    const input = event.target
    if (input.dataset.custom) {
      const key = input.dataset.custom
      state.formCustom[key] = input.value
      const radio = document.querySelector(
        `input[type="radio"][data-key="${CSS.escape(key)}"][value="__custom__"]`,
      )
      if (radio?.checked) state.formAnswers[key] = input.value
      return
    }
    if (input.dataset.key) state.formAnswers[input.dataset.key] = input.value
  })
  $("#form-submit").addEventListener("click", submitForm)
  $("#form-cancel").addEventListener("click", cancelForm)

  $("#hotkeys").addEventListener("click", toggleKeys)
  $("#keys-search").addEventListener("input", renderKeys)
  $("#keys-wrap").addEventListener("click", (event) => {
    if (event.target === $("#keys-wrap")) closeKeys()
  })
  $("#skills-search").addEventListener("input", renderSkillPicker)
  $("#skills-list").addEventListener("click", (event) => {
    const row = event.target.closest("[data-skill-id]")
    if (!row) return
    closeSkills()
    insertSkillMention(row.dataset.skillId, row.dataset.skillName)
  })
  $("#skills-wrap").addEventListener("click", (event) => {
    if (event.target === $("#skills-wrap")) closeSkills()
  })

  document.addEventListener("keydown", (event) => {
    const mod = event.ctrlKey || event.metaKey
    const key = event.key.toLowerCase()
    if (mod && key === "p") {
      event.preventDefault()
      toggleKeys()
      return
    }
    if (mod && key === "m") {
      event.preventDefault()
      if (state.currentId) openModelMenu()
      return
    }
    if (mod && key === "b") {
      event.preventDefault()
      sendToBackground()
      return
    }
    if (event.altKey && key === "k") {
      event.preventDefault()
      focusSessionSearch()
      return
    }
    if (event.altKey && key === "n") {
      event.preventDefault()
      createSession().catch((error) => toast(error.message, "error"))
      return
    }
    if (event.altKey && key === "r") {
      event.preventDefault()
      if (state.currentId) openSessionDialog("rename", state.currentId)
      return
    }
    if (event.altKey && event.shiftKey && key === "d") {
      event.preventDefault()
      if (state.currentId) openSessionDialog("delete", state.currentId)
      return
    }
    if (event.altKey && key === "e") {
      event.preventDefault()
      cycleEffort()
      return
    }
    if (event.altKey && key === "a") {
      event.preventDefault()
      cycleAgent()
      return
    }
    if (event.altKey && !event.shiftKey && key === "d") {
      event.preventDefault()
      if ($("#diff-wrap").hidden) openDiff()
      else closeDiff()
      return
    }
    if (event.altKey && key === "s") {
      event.preventDefault()
      toggleSkills()
    }
  })

  $("#timeline").addEventListener("click", (event) => {
    const edit = event.target.closest("[data-edit]")
    if (edit) {
      openEdit(edit.dataset.edit)
      return
    }
    const fork = event.target.closest("[data-fork]")
    if (fork) {
      forkSession(state.currentId, fork.dataset.fork)
      return
    }
    if (event.target.closest("[data-load-older]")) {
      loadOlderMessages()
      return
    }
    const run = event.target.closest("[data-edit-run]")
    if (run) {
      runEdit()
      return
    }
    const cancel = event.target.closest("[data-edit-cancel]")
    if (cancel) {
      cancelEdit()
      return
    }
    const image = event.target.closest("img")
    if (image && image.closest("#timeline")) {
      $("#lightbox-img").src = image.currentSrc || image.src
      $("#lightbox").hidden = false
      return
    }
    const copy = event.target.closest("[data-copy]")
    if (copy) {
      const code = copy.closest(".code")?.querySelector("code")?.innerText || ""
      navigator.clipboard.writeText(code).then(() => toast("copied"))
      return
    }
    const tool = event.target.closest("[data-tool]")
    if (tool) {
      const key = tool.dataset.tool
      if (state.expanded.has(key)) {
        state.expanded.delete(key)
        state.closed.add(key)
      } else {
        state.expanded.add(key)
        state.closed.delete(key)
      }
      const message = messageById(tool.dataset.msg)
      if (message) renderMessageNode(message)
      return
    }
    const reason = event.target.closest("[data-reason]")
    if (reason) {
      const key = reason.dataset.reason
      if (state.expanded.has(key)) state.expanded.delete(key)
      else state.expanded.add(key)
      const article = reason.closest("article[data-id]")
      const message = messageById(article?.dataset.id)
      if (message) renderMessageNode(message)
    }
  })

  $("#timeline").addEventListener("input", (event) => {
    const textarea = event.target.closest("[data-edit-text]")
    if (!textarea || !state.edit) return
    state.edit.text = textarea.value
    updateEditRun()
  })

  $("#timeline").addEventListener("keydown", (event) => {
    if (!event.target.closest("[data-edit-text]")) return
    if (event.key === "Escape") {
      event.preventDefault()
      cancelEdit()
      return
    }
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault()
      runEdit()
    }
  })

  let jumpFrame = 0
  $("#timeline").addEventListener("scroll", () => {
    state.stick = isStuck()
    if (!jumpFrame) {
      jumpFrame = requestAnimationFrame(() => {
        jumpFrame = 0
        updateJumpCurrent()
      })
    }
  })

  $("#jump-rail").addEventListener("mouseenter", showJumpList)
  $("#jump-rail").addEventListener("mouseleave", scheduleJumpHide)
  $("#jump-list").addEventListener("mouseenter", showJumpList)
  $("#jump-list").addEventListener("mouseleave", scheduleJumpHide)
  $("#jump-rail").addEventListener("mouseover", (event) => {
    const dot = event.target.closest("[data-jump]")
    if (dot) highlightJump(Number(dot.dataset.jump))
  })
  $("#jump-list").addEventListener("mouseover", (event) => {
    const item = event.target.closest("[data-jump]")
    if (item) highlightJump(Number(item.dataset.jump))
  })
  for (const selector of ["#jump-rail", "#jump-list"]) {
    $(selector).addEventListener("click", (event) => {
      const target = event.target.closest("[data-jump]")
      if (target) jumpTo(Number(target.dataset.jump))
    })
  }

  window.addEventListener("resize", () => {
    renderJump()
    closeSessionMenu()
  })

  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => renderJump()).observe($("#jump"))
  }

  $("#timeline").addEventListener(
    "load",
    (event) => {
      if (event.target instanceof HTMLImageElement && state.stick) scrollBottom()
    },
    true,
  )

  $("#lightbox").addEventListener("click", () => ($("#lightbox").hidden = true))
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      $("#lightbox").hidden = true
      setSidebar(false)
      closeModelMenu()
      closeEffortMenu()
      closeAgentMenu()
      closeDiff()
      $("#mcp-menu").hidden = true
      closeSessionMenu()
      closeSessionDialog()
      closeKeys()
      closeSkills()
      closePromptMenu()
      stopDirEdit()
    }
  })

  setInterval(() => {
    frame += 1
    const spin = document.querySelector(".spin")
    if (spin) spin.textContent = frames[frame % frames.length]
  }, 80)

  setInterval(() => {
    if (document.hidden) return
    loadActive()
    loadQuestions()
    loadSessions(false)
    loadMcp()
  }, 10_000)

  setInterval(() => {
    if (document.hidden) return
    loadLimits()
  }, 60_000)
}

/* ----------------------------------- boot ---------------------------------- */

async function boot() {
  wire()
  loadRecentDirs()
  loadCollapsedSessions()
  state.lastModel = loadLastModel()
  connect()
  try {
    const info = await api("/api/info")
    $("#version").textContent = info.version || ""
  } catch {
    /* ignore */
  }
  await loadActive()
  await loadModels()
  await loadLimits()
  await loadCommands()
  await loadSkills()
  if (!state.currentId) await Promise.all([loadAgents(), loadMcp()])
  await loadSessions(true)
  await loadQuestions()
  if (!state.lastModel) {
    const model = currentModel()
    if (model) rememberModel(model)
  }
  updateStatus()
}

boot()

if (globalThis.location?.hostname === "127.0.0.1" || globalThis.location?.hostname === "localhost") {
  globalThis.__oc = state
}
