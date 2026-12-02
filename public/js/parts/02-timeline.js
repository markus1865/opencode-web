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
  const el = $("#timeline-body")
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

