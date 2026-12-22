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
      )}" aria-label="Message ${index + 1}: ${esc(snippet(message, 90))}"></button>`
    })
    .join("")
  list.innerHTML = users
    .map(
      (message, index) =>
        `<button class="jump-item" data-jump="${index}" aria-label="Message ${index + 1}: ${esc(
          snippet(message, 110),
        )}">${esc(snippet(message, 110))}</button>`,
    )
    .join("")
  updateJumpCurrent(true)
}

const JUMP_TOP_TOLERANCE = 16
const JUMP_LOCK_MS = 300
let jumpLockUntil = 0
let jumpAtEnd = false

function isAtChatEnd() {
  const timeline = $("#timeline")
  return timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight <= 1
}

function isChatScrollable() {
  const timeline = $("#timeline")
  return timeline.scrollHeight > timeline.clientHeight + 1
}

function jumpIndexAt(users, positions, heights, top) {
  let current = 0
  users.forEach((message, index) => {
    const position = positions.get(message.id)
    if (position === undefined) return
    if (offsetAt(heights, position) <= top + JUMP_TOP_TOLERANCE) current = index
  })
  return current
}

function markJumpCurrent(index) {
  document.querySelectorAll(".jump-dot").forEach((dot, position) => {
    dot.classList.toggle("current", position === index)
  })
}

function updateJumpCurrent(force = false) {
  if (!force && Date.now() < jumpLockUntil) return
  const users = userMessages()
  if (!users.length) return
  const timeline = $("#timeline")
  if (!force) jumpAtEnd = isAtChatEnd()
  if (isAtChatEnd()) {
    markJumpCurrent(users.length - 1)
    return
  }
  const rows = timelineRows()
  const heights = timelineHeights(rows)
  const positions = new Map(rows.map((row, index) => [row.id, index]))
  const body = $("#timeline-body")
  const bodyTop = body.getBoundingClientRect().top - timeline.getBoundingClientRect().top + timeline.scrollTop
  markJumpCurrent(jumpIndexAt(users, positions, heights, timeline.scrollTop - bodyTop))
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
  const rows = timelineRows()
  const heights = timelineHeights(rows)
  const position = rows.findIndex((row) => row.id === message.id)
  if (position === -1) return
  const timeline = $("#timeline")
  const body = $("#timeline-body")
  const topSpacer = body.querySelector("[data-spacer='top']")
  const range = state.renderedRange
  if (!topSpacer || !range) return
  const timelineTop = timeline.getBoundingClientRect().top
  const spacerBox = topSpacer.getBoundingClientRect()
  const spacerTop = spacerBox.top - timelineTop + timeline.scrollTop
  const offset = offsetAt(heights, position) - offsetAt(heights, range.start)
  const target = spacerTop + spacerBox.height + offset
  state.stick = false
  jumpAtEnd = false
  jumpLockUntil = Date.now() + JUMP_LOCK_MS
  timeline.scrollTop = Math.max(0, target - 14)
  markJumpCurrent(index)
  paintTimelineAtScroll()
  flashTimelineRow(message.id)
  hideJumpList()
}

function jumpToEnd() {
  state.stick = true
  jumpAtEnd = true
  jumpLockUntil = Date.now() + JUMP_LOCK_MS
  scrollBottom()
  paintTimelineAtScroll()
  scrollBottom()
  markJumpCurrent(userMessages().length - 1)
  hideJumpList()
}

function currentJumpIndex() {
  return [...document.querySelectorAll(".jump-dot")].findIndex((dot) => dot.classList.contains("current"))
}

async function jumpBy(step) {
  const users = userMessages()
  if (!users.length) {
    if (step > 0) {
      if (jumpAtEnd || isAtChatEnd()) focusPrompt()
      else jumpToEnd()
    }
    return
  }
  const current = Math.max(0, currentJumpIndex())
  const total = users.length
  if (step > 0 && current >= total - 1) {
    if (jumpAtEnd || isAtChatEnd()) focusPrompt()
    else jumpToEnd()
    return
  }
  if (step < 0 && current >= total - 1 && jumpAtEnd && isChatScrollable()) {
    jumpTo(total - 1)
    return
  }
  if (step < 0 && current === 0 && (await loadOlderMessages())) {
    const index = userMessages().findIndex((message) => message.id === users[0].id)
    if (index > 0) {
      jumpTo(index - 1)
      return
    }
  }
  jumpTo(Math.max(0, Math.min(total - 1, current + step)))
}

function visibleSessions() {
  const lookup = sessionLookup()
  if (!state.query) return state.sessions.filter((session) => hasLoadedParent(session, lookup))
  const query = state.query.toLowerCase()
  const local = [...state.sessions, ...(state.archivedSessions || [])].filter(
    (session) =>
      (session.title || "").toLowerCase().includes(query) ||
      (session.id || "").toLowerCase().includes(query) ||
      (session.location?.directory || "").toLowerCase().includes(query),
  )
  if (!state.searchResults) return local.filter((session) => hasLoadedParent(session, lookup))
  const merged = new Map(state.searchResults.map((session) => [session.id, session]))
  for (const session of local) merged.set(session.id, session)
  return [...merged.values()]
    .sort(sortByPrompted)
    .filter((session) => hasLoadedParent(session, lookup))
}

function sessionLookup() {
  const lookup = new Map()
  for (const session of [...state.sessions, ...(state.archivedSessions || []), ...(state.searchAncestors || [])]) {
    lookup.set(session.id, session)
  }
  return lookup
}

function hasLoadedParent(session, lookup) {
  const seen = new Set()
  let parentID = session.parentID
  while (parentID) {
    if (seen.has(parentID)) return false
    seen.add(parentID)
    const parent = lookup.get(parentID)
    if (!parent) return false
    parentID = parent.parentID
  }
  return true
}

function updateSessionSelection(sessionID, mode, rowIDs) {
  if (mode === "range" || mode === "range-add") {
    const anchorID = rowIDs.includes(state.selectionAnchor) ? state.selectionAnchor : sessionID
    const from = rowIDs.indexOf(anchorID)
    const to = rowIDs.indexOf(sessionID)
    if (from === -1 || to === -1) return
    if (mode === "range") state.selectedSessions.clear()
    const start = Math.min(from, to)
    const end = Math.max(from, to)
    for (const id of rowIDs.slice(start, end + 1)) state.selectedSessions.add(id)
    state.selectionAnchor = anchorID
  } else if (mode === "toggle") {
    if (state.selectedSessions.has(sessionID)) state.selectedSessions.delete(sessionID)
    else state.selectedSessions.add(sessionID)
    state.selectionAnchor = sessionID
  } else {
    return
  }
  renderSessions()
}

function resetSessionSelection() {
  state.selectedSessions.clear()
  state.selectionAnchor = null
}

function clearSessionSelection() {
  resetSessionSelection()
  renderSessions()
}

function loadedSessionIDs() {
  const ids = new Set()
  for (const session of [
    ...state.sessions,
    ...(state.archivedSessions || []),
    ...(state.searchResults || []),
  ]) {
    ids.add(session.id)
  }
  return ids
}

function renderSessionSelectionBar() {
  const bar = $("#session-selection")
  if (!bar) return
  const loaded = loadedSessionIDs()
  for (const id of state.selectedSessions) {
    if (!loaded.has(id)) state.selectedSessions.delete(id)
  }
  bar.hidden = state.selectedSessions.size === 0
  if (!bar.hidden) $("#selection-count").textContent = `${state.selectedSessions.size} selected`
}

function setQuery(value) {
  state.query = value
  state.searchResults = null
  state.searchAncestors = null
  $("#search-clear").hidden = !value
  renderSessions()
  clearTimeout(state.searchTimer)
  if (!value) {
    state.searchToken += 1
    return
  }
  state.searchTimer = setTimeout(() => searchSessions(value), 250)
}

async function lookupSessionID(query) {
  if (!/^(ses|cop)_[a-zA-Z0-9_-]+$/.test(query) || !backendEnabled(sessionBackend(query))) return null
  try {
    const body = await api(`/api/session/${encodeURIComponent(query)}`)
    const session = body.data || body
    if (session?.id !== query) return null
    const lookup = sessionLookup()
    const ancestors = []
    const seen = new Set([session.id])
    let parentID = session.parentID
    while (parentID && !lookup.has(parentID) && !seen.has(parentID)) {
      seen.add(parentID)
      const parentBody = await api(`/api/session/${encodeURIComponent(parentID)}`)
      const parent = parentBody.data || parentBody
      if (parent?.id !== parentID) break
      ancestors.push(parent)
      lookup.set(parent.id, parent)
      parentID = parent.parentID
    }
    return { session, ancestors }
  } catch {
    // Partial IDs and deleted sessions may not resolve; keep normal search results.
    return null
  }
}

async function searchSessions(query) {
  const token = ++state.searchToken
  try {
    const [body, match] = await Promise.all([
      api(`/api/session?limit=${config.sessionPageSize}&order=desc&search=${encodeURIComponent(query)}`),
      lookupSessionID(query),
    ])
    if (token !== state.searchToken || state.query !== query) return
    const results = [...(body.data || []), ...(match ? [match.session] : [])]
    state.searchAncestors = match?.ancestors || []
    state.searchResults = [...new Map(results
      .filter((session) => backendEnabled(sessionBackend(session.id)))
      .map((session) => [session.id, session])).values()]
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
  const family = [...state.sessions, ...(state.archivedSessions || [])].filter(
    (item) => item.parentID === session.id,
  )
  const waiting =
    state.questions.has(session.id) || family.some((item) => state.questions.has(item.id))
  const running = state.active.has(session.id) || family.some((item) => state.active.has(item.id))
  const dot = waiting ? "waiting" : running ? "running" : state.unread.has(session.id) ? "unread" : ""
  const question = waiting
    ? `<span class="s-question">${state.questions.has(session.id) ? "answer needed" : "subagent needs answer"}</span> · `
    : ""
  const title = esc(session.title?.trim() || "untitled")
  const sessionID = esc(session.id)
  const directory = session.location?.directory || ""
  const short = directory ? directory.split("/").filter(Boolean).pop() : ""
  const sub = Boolean(session.parentID)
  const hasSubs = childCount > 0
  const archived =
    session.time?.archived != null ||
    (state.archivedSessions || []).some((item) => item.id === session.id)
  const pinned = state.pins.has(session.id)
  const selected = state.selectedSessions.has(session.id)
  const canPin = !sub && !archived
  const sessionAgent = sessionBackend(session.id)
  const badge = backendChoice()
    ? ` · <span class="s-backend ${sessionAgent}" title="${
        sessionAgent === "copilot" ? "Copilot CLI session" : "OpenCode session"
      }">${sessionAgent === "copilot" ? "cc" : "oc"}</span>`
    : ""
  const fold = hasSubs
    ? `<button class="session-fold" data-fold="${sessionID}" title="${
        collapsed ? "Show" : "Hide"
      } ${childCount} subagent${childCount === 1 ? "" : "s"}">${collapsed ? "▸" : "▾"}</button>`
    : ""
  const pinButton = canPin
    ? `<button class="session-pin${pinned ? " on" : ""}" data-pin="${sessionID}" title="${
        pinned ? "Unpin session" : "Pin session to the top"
      }" aria-label="${pinned ? "Unpin" : "Pin"} ${title}" aria-pressed="${pinned}">⚑</button>`
    : ""
  const action = archived
    ? `<button class="session-archive restore" data-restore="${sessionID}" title="Restore session" aria-label="Restore ${title}">⊞</button>`
    : `<button class="session-archive" data-archive="${sessionID}" title="Archive session" aria-label="Archive ${title}">⊟</button>`
  return `<div class="session-wrap ${
    session.id === state.currentId ? "current" : ""
  } ${sub ? "sub" : "root"} ${canPin ? "has-pin" : ""} ${archived ? "archived" : ""} ${
    pinned ? "pinned" : ""
  } ${selected ? "selected" : ""}">
    <button class="session ${session.id === state.currentId ? "current" : ""} ${
      waiting ? "waiting" : ""
    } ${sub ? "sub" : ""} ${hasSubs ? "has-subs" : ""}" data-session="${sessionID}"
      title="Ctrl or Cmd click to select. Shift click to select a range.">
      <span class="s-dot ${dot}"></span>
      <span class="s-body">
        <span class="s-title">${sub ? `<span class="s-arrow">↳</span> ` : ""}${title}</span>
        <span class="s-meta">${question}${ago(promptTime(session))}${badge}${
          short ? ` · <span class="s-dir">${esc(short)}</span>` : ""
        }${hasSubs ? ` · ${childCount} sub` : ""}${
          archived && state.query ? ` · <span class="s-archived">archived</span>` : ""
        }</span>
      </span>
    </button>
    ${fold}
    ${pinButton}
    ${action}
    <button class="session-more" data-more="${sessionID}" title="Session actions">⋯</button>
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

function hasRootSession(tree, sessionID) {
  return tree.roots.some((root) => root.id === sessionID)
}

function addToParentGroup(tree, session) {
  const group = tree.groups.get(session.parentID) || []
  group.push(session)
  tree.groups.set(session.parentID, group)
}

const RECENT_SESSION_LIMIT = config.recentSessions

function olderHead(count, open, status = "", more = false) {
  return `<div class="session-group-head">
    <button class="older-head" data-older aria-expanded="${open}" title="${
      open ? "Hide" : "Show"
    } ${count} loaded older session${count === 1 ? "" : "s"}${more ? "; more may be available" : ""}">
      <span class="older-arrow">${open ? "▾" : "▸"}</span>
      <span>older</span>
      <span class="older-count">${count}${more ? "+" : ""}</span>
      ${status && !open ? `<span class="s-dot group-dot ${status}" title="A hidden session ${status === "waiting" ? "needs an answer" : "is working"}"></span>` : ""}
    </button>
    ${count ? '<button class="archive-older" data-archive-older title="Archive loaded older sessions and subagents">archive loaded</button>' : ""}
  </div>`
}

function archivedHead(count, open, status = "", more = false) {
  return `<button class="older-head archived-head" data-archived aria-expanded="${open}" title="${
    open ? "Hide" : "Show"
  } ${count} loaded archived session${count === 1 ? "" : "s"}${more ? "; more may be available" : ""}">
    <span class="older-arrow">${open ? "▾" : "▸"}</span>
    <span>archived</span>
    <span class="older-count">${count}${more ? "+" : ""}</span>
    ${status && !open ? `<span class="s-dot group-dot ${status}" title="A hidden session ${status === "waiting" ? "needs an answer" : "is working"}"></span>` : ""}
  </button>`
}

function loadMoreButton(group, loading) {
  return `<button class="session-load-more" data-load-sessions="${group}" aria-disabled="${Boolean(loading)}">${loading ? "loading…" : "load more"}</button>`
}

function hiddenGroupStatus(roots, groups) {
  const ids = []
  for (const root of roots) {
    ids.push(root.id)
    for (const child of groups.get(root.id) || []) ids.push(child.id)
  }
  if (ids.some((id) => state.questions.has(id))) return "waiting"
  if (ids.some((id) => state.active.has(id))) return "running"
  return ""
}

function olderSessionIDs() {
  const roots = state.sessions
    .filter((session) => !session.parentID && !state.pins.has(session.id))
    .sort(sortByPrompted)
    .slice(RECENT_SESSION_LIMIT)
  const rootIDs = new Set(roots.map((session) => session.id))
  return state.sessions
    .filter((session) => rootIDs.has(session.id) || rootIDs.has(session.parentID))
    .map((session) => session.id)
}

function recentRootIds() {
  const roots = state.sessions.filter((session) => !session.parentID).sort(sortByPrompted)
  const ids = new Set()
  for (const session of roots) {
    if (state.pins.has(session.id)) continue
    if (ids.size >= RECENT_SESSION_LIMIT) break
    ids.add(session.id)
  }
  return ids
}

function sessionListFocus(list) {
  const active = document.activeElement
  if (!active) return null
  if (active === list) return { list: true }
  const loadMore = active.closest("[data-load-sessions]")
  if (loadMore?.dataset.loadSessions && list.contains(loadMore)) return { loadGroup: loadMore.dataset.loadSessions }
  const row = active.closest("[data-session]")
  if (!row || !list.contains(row)) return null
  return { sessionID: row.dataset.session }
}

function restoreSessionListFocus(list, focus) {
  if (!focus) return
  if (focus.loadGroup) {
    const button = [...list.querySelectorAll("[data-load-sessions]")].find(
      (item) => item.dataset.loadSessions === focus.loadGroup,
    )
    if (button) {
      button.focus({ preventScroll: true })
      return
    }
  }
  if (focus.sessionID) {
    const row = [...list.querySelectorAll("[data-session]")].find(
      (item) => item.dataset.session === focus.sessionID,
    )
    if (row) {
      row.focus({ preventScroll: true })
      return
    }
  }
  list.focus({ preventScroll: true })
}

function renderSessions() {
  const list = $("#session-list")
  renderSessionSelectionBar()
  const focus = sessionListFocus(list)
  const sessions = visibleSessions()
  const lookup = sessionLookup()
  const archivedSessions = (state.archivedSessions || []).filter((session) =>
    hasLoadedParent(session, lookup),
  )
  const activePage = state.sessionPages?.active
  const archivedPage = state.sessionPages?.archived
  if (!sessions.length && (state.query || (!archivedSessions.length && !activePage?.more && !archivedPage?.more))) {
    list.innerHTML = `<div class="side-empty">${state.query ? "no matches" : "no sessions"}</div>`
    restoreSessionListFocus(list, focus)
    renderTabs()
    return
  }
  const scroll = list.scrollTop
  const tree = sessionTree(sessions)
  const { roots, groups } = tree
  const archivedTree = state.query ? null : sessionTree(archivedSessions)
  for (const orphan of tree.orphans) {
    // An active child can have an archived parent. Group it with the parent,
    // so the parent row gets a fold control for it.
    if (archivedTree && hasRootSession(archivedTree, orphan.parentID)) {
      addToParentGroup(archivedTree, orphan)
    }
  }
  const html = []
  if (!sessions.length) html.push(`<div class="side-empty">no sessions</div>`)
  const needsAnswer = (session) =>
    state.questions.has(session.id) ||
    (groups.get(session.id) || []).some((child) => state.questions.has(child.id))
  const waiting = roots.filter(needsAnswer)
  if (waiting.length) {
    html.push(`<div class="side-label waiting-label">needs answer</div>`)
    html.push(...sessionRows(waiting, groups))
  }
  const pinned = roots.filter((session) => state.pins.has(session.id) && !needsAnswer(session))
  if (pinned.length) {
    html.push(`<div class="side-label pinned-label">pinned</div>`)
    html.push(...sessionRows(pinned, groups))
  }
  const rest = roots.filter((session) => !state.pins.has(session.id) && !needsAnswer(session))
  if (state.query) {
    html.push(...sessionRows(rest, groups))
    for (const orphan of tree.orphans) html.push(sessionRow(orphan))
  } else {
    const recent = rest.slice(0, RECENT_SESSION_LIMIT)
    const older = rest.slice(RECENT_SESSION_LIMIT)
    html.push(...sessionRows(recent, groups))
    if (older.length || activePage?.more) {
      html.push(olderHead(older.length, state.olderOpen, hiddenGroupStatus(older, groups), activePage?.more))
      if (state.olderOpen) {
        html.push(...sessionRows(older, groups))
        if (activePage?.more) html.push(loadMoreButton("active", activePage.loading))
      }
    }
  }
  if (archivedTree && (archivedSessions.length || archivedPage?.more)) {
    html.push(
      archivedHead(
        archivedSessions.length,
        state.archivedOpen,
        hiddenGroupStatus([...archivedTree.roots, ...archivedTree.orphans], archivedTree.groups),
        archivedPage?.more,
      ),
    )
    if (state.archivedOpen) {
      html.push(...sessionRows(archivedTree.roots, archivedTree.groups))
      for (const orphan of archivedTree.orphans) html.push(sessionRow(orphan))
      if (archivedPage?.more) html.push(loadMoreButton("archived", archivedPage.loading))
    }
  }
  list.innerHTML = html.join("")
  list.scrollTop = scroll
  restoreSessionListFocus(list, focus)
  renderTabs()
}

function updateHeader() {
  const session =
    state.sessions.find((item) => item.id === state.currentId) ||
    (state.archivedSessions || []).find((item) => item.id === state.currentId)
  $("#session-dir").textContent = session?.location?.directory || ""
  renderAwayMode()
  renderCopilotPermission()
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
  if (state.currentId && model && variants.length && activeBackend() === "opencode") {
    effort.textContent = effortLabel(model.variant || "default")
    effort.title = "Select reasoning effort (Alt+E)"
    effort.hidden = false
  } else {
    effort.hidden = true
  }
  const lastAssistant = [...state.messages].reverse().find((message) => message.type === "assistant")
  const agentPill = $("#agent-pill")
  if (state.currentId && state.agents.length && activeBackend() === "opencode") {
    const agentID = currentAgent()
    agentPill.textContent = state.agents.find((agent) => agent.id === agentID)?.name || titleCase(agentID)
    agentPill.hidden = false
  } else {
    agentPill.hidden = true
  }
  $("#changes-pill").hidden = !state.currentId
  $("#related-changes-pill").hidden = !state.currentId
  const runningTool = lastAssistant?.content?.some(
    (part) => part.type === "tool" && part.state?.status === "running",
  )
  $("#background").hidden = !runningTool || activeBackend() === "copilot"
  $("#stop").hidden = !state.busy
  $("#queue-send").hidden = !state.busy || activeBackend() === "copilot"
  renderUndo()
  renderBackend()
}

const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]
let frame = 0

function updateWorkbar() {
  const bar = $("#workbar")
  if (!bar) return
  const waiting =
    state.questions.size > 0 || state.permissions.length > 0 || state.forms.length > 0
  bar.dataset.state = workbarState(state.active.size, waiting)
  bar.disabled = !waiting
  bar.title = waiting ? "Jump to the latest unanswered question" : "Overall session activity"
  bar.setAttribute("aria-label", bar.title)
  const thinkbar = $("#thinkbar")
  if (thinkbar) {
    thinkbar.dataset.state = thinkbarState(state.busy, waiting)
    thinkbar.disabled = !waiting
    thinkbar.title = waiting ? "Jump to the latest unanswered question" : "Current session activity"
    thinkbar.setAttribute("aria-label", thinkbar.title)
  }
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
  const usage = activeBackend() === "opencode" ? usageParts() : ""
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
