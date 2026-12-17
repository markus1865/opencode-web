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
  // Copilot CLI sessions cannot rewind history, so they get no edit or fork.
  const rewindable = !String(state.currentId || "").startsWith("cop_")
  const edit = editing || !rewindable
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

function contentHtml(content, options = {}) {
  const includeImages = options.includeImages !== false
  return (content || [])
    .map((item) => {
      if (!item) return ""
      if (item.type === "text") return `<pre>${esc(item.text)}</pre>`
      if (item.type === "file") {
        const src = mediaUrl(item.uri)
        if ((item.mime || "").startsWith("image/") && src) {
          return includeImages ? imageTag(src, item.name || "") : ""
        }
        return `<span class="file-chip">${esc(item.name || item.uri || "file")}</span>`
      }
      return `<pre>${esc(JSON.stringify(item, null, 2))}</pre>`
    })
    .join("")
}

function imageFilesHtml(content) {
  return (content || [])
    .map((item) => {
      if (item?.type !== "file" || !(item.mime || "").startsWith("image/")) return ""
      const src = mediaUrl(item.uri)
      return src ? imageTag(src, item.name || "") : ""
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
  const content = part.state?.content
  const images = imageFilesHtml(content)
  const body = open
    ? `<div class="tool-body">
      ${inputBlock}
      ${
        status === "error"
          ? `<pre class="err">${esc(errorText(part.state?.error))}</pre>${contentHtml(content, { includeImages: false })}`
          : contentHtml(content, { includeImages: false })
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
    ${images ? `<div class="tool-images">${images}</div>` : ""}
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
  const usage = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
  for (let i = from; i <= index; i += 1) {
    const item = state.messages[i]
    if (item.type !== "assistant") continue
    const used = item.tokens
    if (used) {
      usage.input += used.input || 0
      usage.output += used.output || 0
      usage.reasoning += used.reasoning || 0
      usage.cacheRead += used.cache?.read || 0
      usage.cacheWrite += used.cache?.write || 0
    }
    if (item.time?.streamed === undefined) {
      complete = false
      break
    }
    time += Math.max(0, item.time.streamed - (item.time.firstToken ?? item.time.created))
    tokens += (used?.output ?? 0) + (used?.reasoning ?? 0)
  }
  const tps = complete && time > 0 && tokens > 0 ? tokens / (time / 1000) : null
  const duration = message.time?.completed
    ? Math.max(0, message.time.completed - (startMessage.time?.created ?? message.time.created))
    : 0
  return { duration, tps, usage }
}

function tokenUsageHtml(usage) {
  if (!usage) return ""
  const output = usage.output + usage.reasoning
  const total = usage.input + output + usage.cacheRead + usage.cacheWrite
  if (!total) return ""
  const title = [
    `input ${usage.input}`,
    `output ${usage.output}`,
    `reasoning ${usage.reasoning}`,
    `cache read ${usage.cacheRead}`,
    `cache write ${usage.cacheWrite}`,
    `total ${total}`,
  ].join(" · ")
  const label = [`${fmtNum(usage.input)} in`, `${fmtNum(output)} out`]
  if (usage.cacheRead) label.push(`${fmtNum(usage.cacheRead)} cache hit`)
  return `<span title="${esc(title)}">${esc(label.join(" · "))}</span>`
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
  const usage = tokenUsageHtml(stats?.usage)
  if (usage) parts.push(usage)
  parts.push(`<span>${esc(fullStamp(completed))}</span>`)
  return `<div class="reply-meta">${parts.join(`<span class="sep">·</span>`)}</div>`
}

function renderAssistant(message, previous) {
  const parts = (message.content || []).map((part, index) => renderPart(message, part, index)).join("")
  const model = message.model ? `${message.model.providerID}/${message.model.id}` : ""
  const sameAgent =
    previous?.type === "assistant" &&
    previous.agent === message.agent &&
    previous.model?.id === message.model?.id &&
    previous.model?.providerID === message.model?.providerID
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
    return `<article class="msg" data-id="${esc(message.id)}"><div class="notice"><span class="notice-type">compaction</span> ${esc(
      message.status || "",
    )}</div></article>`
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

let pendingBottomScroll = null

function scrollBottom() {
  const el = $("#timeline")
  el.scrollTop = el.scrollHeight
  pendingBottomScroll = el.scrollTop
}

function updateTimelineStick() {
  const el = $("#timeline")
  // A queued scroll event can arrive after an image has expanded the content.
  const wasBottomScroll = pendingBottomScroll !== null && el.scrollTop === pendingBottomScroll
  pendingBottomScroll = null
  if (!state.stick || !wasBottomScroll) state.stick = isStuck()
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

const MESSAGE_ROW_ESTIMATE = 96
const OLDER_ROW_ESTIMATE = 32
const OLDER_ROW_ID = "@older"
const VISIBLE_ROW_OVERSCAN = 6
const OLDER_TRIGGER_PX = 600

function timelineRows() {
  const rows = []
  let previous = null
  if (state.loadingOlder) rows.push({ id: OLDER_ROW_ID, older: true })
  for (const message of state.messages) {
    if (message.type === "idle") continue
    rows.push({ id: message.id, message, previous })
    previous = message
  }
  if (state.edit && !messageById(state.edit.messageID)) rows.push({ id: state.edit.messageID, draft: true })
  return rows
}

function rowHeight(row) {
  const estimate = row.older ? OLDER_ROW_ESTIMATE : MESSAGE_ROW_ESTIMATE
  return state.rowHeights.get(row.id) ?? estimate
}

function timelineHeights(rows) {
  return rows.map(rowHeight)
}

function renderTimelineRow(row) {
  if (row.older) return `<div class="timeline-progress" data-row-id="${OLDER_ROW_ID}">loading older…</div>`
  if (row.draft) return renderDraft()
  return renderMessage(row.message, row.previous)
}

function isTimelineRowNode(node) {
  return node.matches("article.msg, .timeline-progress")
}

function paintEmptyTimeline() {
  $("#timeline-body").innerHTML = emptyState()
  state.renderedRange = null
  state.renderedRows = []
  state.renderedHeights = []
}

function timelineRowId(node) {
  return node.getAttribute("data-id") || node.getAttribute("data-row-id") || ""
}

function canReuseTimelineRow(previous, row) {
  if (!previous) return false
  if (previous.message || row.message) return previous.message === row.message
  return true
}

function previousTimelineNodes() {
  const previous = new Map()
  if (!state.renderedRange) return previous
  const nodes = [...$("#timeline-body").children].filter(isTimelineRowNode)
  nodes.forEach((node, position) => {
    const row = state.renderedRows[state.renderedRange.start + position]
    if (!row || row.id !== timelineRowId(node)) return
    previous.set(row.id, { node, row })
  })
  return previous
}

function timelineSpacer(body, position) {
  const found = body.querySelector(`[data-spacer="${position}"]`)
  if (found) return found
  const node = document.createElement("div")
  node.className = "timeline-spacer"
  node.dataset.spacer = position
  if (position === "top") body.insertBefore(node, body.firstChild)
  else body.appendChild(node)
  return node
}

function paintTimelineRows(rows, heights, range) {
  const body = $("#timeline-body")
  if (!state.renderedRange) body.innerHTML = ""
  const previous = previousTimelineNodes()
  const topHeight = offsetAt(heights, range.start)
  const bottomHeight = offsetAt(heights, heights.length) - offsetAt(heights, range.end)
  const top = timelineSpacer(body, "top")
  const bottom = timelineSpacer(body, "bottom")
  top.style.height = `${topHeight}px`
  bottom.style.height = `${bottomHeight}px`
  let cursor = top.nextSibling
  for (let index = range.start; index < range.end; index += 1) {
    const row = rows[index]
    const old = previous.get(row.id)
    let node
    if (old && canReuseTimelineRow(old.row, row)) {
      node = old.node
      previous.delete(row.id)
    } else {
      node = nodeFrom(renderTimelineRow(row))
    }
    if (!node) continue
    if (node === cursor) cursor = node.nextSibling
    else body.insertBefore(node, cursor)
  }
  for (const old of previous.values()) old.node.remove()
  state.renderedRows = rows
  state.renderedHeights = heights.slice()
  state.renderedRange = range
  markFlashRow()
}

function timelineScrollTopForAnchor(anchor, rows, heights) {
  const timeline = $("#timeline")
  if (!anchor) return timeline.scrollTop
  const index = rows.findIndex((row) => row.id === anchor.id)
  if (index === -1) return timeline.scrollTop
  const body = $("#timeline-body")
  const bodyTop = body.getBoundingClientRect().top - timeline.getBoundingClientRect().top + timeline.scrollTop
  return Math.max(0, bodyTop + offsetAt(heights, index) - anchor.viewportOffset)
}

function paintTimelineAtAnchor(anchor) {
  const rows = timelineRows()
  if (!rows.length) {
    paintEmptyTimeline()
    return
  }
  const heights = timelineHeights(rows)
  const timeline = $("#timeline")
  const scrollTop = timelineScrollTopForAnchor(anchor, rows, heights)
  const range = visibleRange(heights, scrollTop, timeline.clientHeight, VISIBLE_ROW_OVERSCAN)
  paintTimelineRows(rows, heights, range)
  timeline.scrollTop = scrollTop
  measureTimelineRows(anchor)
  scheduleTimelineMeasure()
}

function paintTimelineAtBottom() {
  const rows = timelineRows()
  if (!rows.length) {
    paintEmptyTimeline()
    return
  }
  const heights = timelineHeights(rows)
  const timeline = $("#timeline")
  const total = offsetAt(heights, heights.length)
  const scrollTop = Math.max(0, total - timeline.clientHeight)
  const range = visibleRange(heights, scrollTop, timeline.clientHeight, VISIBLE_ROW_OVERSCAN)
  paintTimelineRows(rows, heights, range)
  scrollBottom()
  measureTimelineRows()
  scrollBottom()
  scheduleTimelineMeasure()
}

function paintTimelineAtScroll() {
  const rows = timelineRows()
  if (!rows.length) return
  const heights = timelineHeights(rows)
  const timeline = $("#timeline")
  const range = visibleRange(heights, timeline.scrollTop, timeline.clientHeight, VISIBLE_ROW_OVERSCAN)
  const current = state.renderedRange
  if (current && current.start === range.start && current.end === range.end) return
  const scrollTop = timeline.scrollTop
  paintTimelineRows(rows, heights, range)
  timeline.scrollTop = scrollTop
  measureTimelineRows()
  scheduleTimelineMeasure()
}

function timelineAnchor() {
  const range = state.renderedRange
  const rows = state.renderedRows
  if (!range || !rows.length) return null
  const timeline = $("#timeline")
  const nodes = [...$("#timeline-body").children].filter(isTimelineRowNode)
  const timelineTop = timeline.getBoundingClientRect().top
  for (let index = 0; index < nodes.length; index += 1) {
    const box = nodes[index].getBoundingClientRect()
    if (box.bottom > timelineTop + 1) {
      const row = rows[range.start + index]
      if (!row) return null
      return { id: row.id, viewportOffset: box.top - timelineTop }
    }
  }
  return null
}

function restoreTimelineAnchor(anchor) {
  const node = timelineRowNode(anchor.id)
  if (!node) return
  const timeline = $("#timeline")
  const offset = node.getBoundingClientRect().top - timeline.getBoundingClientRect().top
  timeline.scrollTop += offset - anchor.viewportOffset
}

function measureTimelineRows(anchor = null) {
  const body = $("#timeline-body")
  const timeline = $("#timeline")
  const rows = state.renderedRows
  const range = state.renderedRange
  if (!range || !rows.length) return
  const nodes = [...body.children].filter(isTimelineRowNode)
  if (nodes.length !== range.end - range.start) return
  const timelineTop = timeline.getBoundingClientRect().top
  const anchorIndex = anchor ? rows.findIndex((row) => row.id === anchor.id) : -1
  const anchorPosition =
    anchorIndex >= range.start && anchorIndex < range.end ? anchorIndex - range.start : -1
  const visible = nodes.findIndex((node) => node.getBoundingClientRect().bottom > timelineTop + 1)
  const boundary = anchorPosition === -1 ? (visible === -1 ? nodes.length : visible) : anchorPosition
  let above = 0
  let total = 0
  nodes.forEach((node, position) => {
    const height = Math.round(node.getBoundingClientRect().height)
    const index = range.start + position
    const old = state.renderedHeights[index]
    state.rowHeights.set(rows[index].id, height)
    if (Math.abs(height - old) < 1) return
    const delta = height - old
    state.renderedHeights[index] = height
    total += delta
    if (position < boundary) above += delta
  })
  if (!total) return
  if (state.stick) scrollBottom()
  else if (anchorPosition === -1) timeline.scrollTop += above
  else {
    const node = nodes[anchorPosition]
    timeline.scrollTop += node.getBoundingClientRect().top - timelineTop - anchor.viewportOffset
  }
}

let timelineMeasureFrame = 0
function scheduleTimelineMeasure() {
  if (timelineMeasureFrame) return
  timelineMeasureFrame = requestAnimationFrame(() => {
    timelineMeasureFrame = 0
    measureTimelineRows()
  })
}

function renderTimeline(forceBottom = false, anchor = null) {
  if (forceBottom) state.stick = true
  const follow = !anchor && (state.stick || isStuck())
  if (follow) {
    state.stick = true
    paintTimelineAtBottom()
  } else paintTimelineAtAnchor(anchor || timelineAnchor())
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

function timelineRowNode(id) {
  const body = $("#timeline-body")
  return (
    body.querySelector(`article[data-id="${CSS.escape(id)}"]`) ||
    body.querySelector(`[data-row-id="${CSS.escape(id)}"]`)
  )
}

let flashRowID = null
let flashRowTimer = 0

function markFlashRow() {
  if (!flashRowID) return
  const node = timelineRowNode(flashRowID)
  if (node) node.classList.add("flash")
}

function flashTimelineRow(id) {
  if (flashRowID) timelineRowNode(flashRowID)?.classList.remove("flash")
  flashRowID = id
  clearTimeout(flashRowTimer)
  markFlashRow()
  flashRowTimer = setTimeout(() => {
    timelineRowNode(id)?.classList.remove("flash")
    flashRowID = null
  }, 1000)
}

function renderedRowIndex(id) {
  const range = state.renderedRange
  if (!range) return -1
  const index = state.renderedRows.findIndex((row) => row.id === id)
  return index >= range.start && index < range.end ? index : -1
}

function renderMessageNode(message) {
  const node = timelineRowNode(message.id)
  if (!node) {
    if (!state.rowHeights.has(message.id)) state.rowHeights.set(message.id, MESSAGE_ROW_ESTIMATE)
    return
  }
  const stick = state.stick || isStuck()
  if (stick) state.stick = true
  const anchor = stick ? null : timelineAnchor()
  const index = renderedRowIndex(message.id)
  const next = nodeFrom(renderMessage(message, previousMessage(message)))
  if (!next) {
    node.remove()
    if (stick) renderTimeline(true)
    else renderTimeline(false, anchor)
    return
  }
  node.replaceWith(next)
  if (index !== -1) {
    const height = Math.round(next.getBoundingClientRect().height)
    state.rowHeights.set(message.id, height)
    state.renderedHeights[index] = height
  }
  if (stick) scrollBottom()
  else if (anchor) restoreTimelineAnchor(anchor)
  scheduleTimelineMeasure()
  if (message.type === "assistant") renderTodos()
}

function maybeLoadOlder() {
  if (!state.olderCursor || state.loadingOlder) return
  if ($("#timeline").scrollTop > OLDER_TRIGGER_PX) return
  loadOlderMessages()
}

let timelineScrollFrame = 0
function scheduleTimelineScroll() {
  if (timelineScrollFrame) return
  timelineScrollFrame = requestAnimationFrame(() => {
    timelineScrollFrame = 0
    paintTimelineAtScroll()
    maybeLoadOlder()
  })
}

$("#timeline").addEventListener("scroll", scheduleTimelineScroll, { passive: true })

if (typeof ResizeObserver !== "undefined") {
  new ResizeObserver(() => scheduleTimelineMeasure()).observe($("#timeline-body"))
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

