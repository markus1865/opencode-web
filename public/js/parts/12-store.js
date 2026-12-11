/* ---------------------------------- wiring --------------------------------- */

const RECENT_DIRS_KEY = "ocweb.dirs"
const RECENT_DIRS_LIMIT = config.recentDirectories
const LAST_MODEL_KEY = "ocweb.model"
const COLLAPSED_KEY = "ocweb.collapsed"
const TABS_KEY = "ocweb.tabs"
const PINS_KEY = "ocweb.pins"
const PINS_MIGRATED_KEY = "ocweb.pins.shared"
const HISTORY_KEY = "ocweb.history"
const STASH_KEY = "ocweb.stash"
const HISTORY_LIMIT = config.historyLimit
const TABS_LIMIT = Math.max(1, Math.floor(config.maxTabs) || 1)
const CLOSED_TABS_LIMIT = config.maxClosedTabs

function readStore(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key) || "null") ?? fallback
  } catch {
    return fallback
  }
}

function writeStore(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* ignore */
  }
}

function trimTabs() {
  if (state.tabs.length > TABS_LIMIT) state.tabs.splice(0, state.tabs.length - TABS_LIMIT)
}

function loadTabs() {
  const list = readStore(TABS_KEY, [])
  if (Array.isArray(list)) {
    state.tabs = [...new Set(list.filter((id) => typeof id === "string"))]
    trimTabs()
  }
}

function persistTabs() {
  writeStore(TABS_KEY, state.tabs)
}

function openTab(sessionID) {
  if (!sessionID || state.tabs.includes(sessionID)) return
  state.tabs.push(sessionID)
  trimTabs()
  persistTabs()
}

function tabSession(sessionID) {
  return (
    state.sessions.find((session) => session.id === sessionID) ||
    (state.archivedSessions || []).find((session) => session.id === sessionID) ||
    { id: sessionID, title: "session" }
  )
}

function renderTabs() {
  const el = $("#tabs")
  if (!el) return
  const tabs = state.tabs.filter((id) => backendEnabled(sessionBackend(id))).map(tabSession)
  el.hidden = tabs.length === 0
  el.innerHTML = tabs
    .map((session, index) => {
      const active = session.id === state.currentId
      const waiting = state.questions.has(session.id)
      const running = state.active.has(session.id)
      const unread = state.unread.has(session.id)
      const dot = waiting ? "waiting" : running ? "running" : unread ? "unread" : ""
      const title = session.title?.trim() || "untitled"
      const label = session.parentID ? `↳ ${title}` : title
      return `<div class="tab${active ? " active" : ""}${waiting ? " waiting" : ""}">
        <button class="tab-main" data-tab="${esc(session.id)}" title="${esc(label)} · Alt+${index + 1}">
          <span class="tab-dot ${dot}"></span><span class="tab-title">${esc(label)}</span>
        </button>
        <button class="tab-close" data-tab-close="${esc(session.id)}" title="Close tab">×</button>
      </div>`
    })
    .join("")
  const active = el.querySelector(".tab.active")
  if (active && !el.hidden) active.scrollIntoView({ block: "nearest", inline: "nearest" })
  document.documentElement.style.setProperty("--tabs-height", el.hidden ? "0px" : "32px")
  updateTabOverflow()
}

function updateTabOverflow() {
  const el = $("#tabs")
  if (!el) return
  el.classList.toggle("can-left", el.scrollLeft > 0)
  el.classList.toggle("can-right", el.scrollLeft + el.clientWidth < el.scrollWidth - 1)
}

function scrollTabsByWheel(event) {
  const el = event.currentTarget
  if (el.scrollWidth <= el.clientWidth) return
  const delta = event.deltaY || event.deltaX
  if (!delta) return
  event.preventDefault()
  el.scrollLeft += delta
}

$("#tabs").addEventListener("wheel", scrollTabsByWheel, { passive: false })
$("#tabs").addEventListener("scroll", updateTabOverflow, { passive: true })
window.addEventListener("resize", updateTabOverflow)

function clearCurrent() {
  state.currentId = null
  localStorage.removeItem("ocweb.session")
  state.messages = []
  state.queueItems = []
  state.revert = null
  state.undoText = ""
  state.lastUser = null
  state.edit = null
  state.busy = false
  state.vcs = null
  state.history = []
  state.historyIndex = -1
  state.stash = []
  state.permissions = []
  state.forms = []
  state.formKey = null
  closeDiff()
  closeBtw()
  closeStash()
  renderSessions()
  renderTimeline(true)
  renderQueue()
  renderUndo()
  renderVcs()
  renderQuestions()
  updateHeader()
  updateStatus()
}

function rememberClosedTab(sessionID) {
  state.closedTabs.push(sessionID)
  if (state.closedTabs.length > CLOSED_TABS_LIMIT) state.closedTabs.shift()
}

function closeTabs(sessionIDs) {
  const ids = new Set(sessionIDs)
  const closed = state.tabs.filter((id) => ids.has(id))
  if (!closed.length) return
  state.tabs = state.tabs.filter((id) => !ids.has(id))
  for (const sessionID of closed) rememberClosedTab(sessionID)
  persistTabs()
  renderTabs()
}

function closeTab(sessionID) {
  const index = state.tabs.indexOf(sessionID)
  if (index === -1) return
  state.tabs.splice(index, 1)
  rememberClosedTab(sessionID)
  persistTabs()
  if (sessionID !== state.currentId) {
    renderTabs()
    return
  }
  const visible = state.tabs.filter((id) => backendEnabled(sessionBackend(id)))
  const next = visible.find((id) => state.tabs.indexOf(id) >= index) || visible[visible.length - 1] || null
  if (next) selectSession(next)
  else clearCurrent()
}

function reopenTab() {
  while (state.closedTabs.length) {
    const sessionID = state.closedTabs.pop()
    if (!sessionID || !backendEnabled(sessionBackend(sessionID))) continue
    selectSession(sessionID)
    return
  }
  toast("No closed tab")
}

function closeCurrentTab() {
  if (state.currentId) closeTab(state.currentId)
}

async function loadPins() {
  const list = readStore(PINS_KEY, [])
  if (Array.isArray(list)) state.pins = new Set(list.filter((id) => typeof id === "string"))
  try {
    let result = await api("/web/pins")
    if (!Array.isArray(result.pins)) throw new Error("Invalid shared pins")
    if (!readStore(PINS_MIGRATED_KEY, false)) {
      if (state.pins.size) {
        result = await api("/web/pins", {
          method: "POST",
          body: JSON.stringify({ add: [...state.pins], remove: [] }),
        })
      }
      if (!Array.isArray(result.pins)) throw new Error("Invalid shared pins")
      writeStore(PINS_MIGRATED_KEY, true)
    }
    state.pins = new Set(result.pins.filter((id) => typeof id === "string"))
    writeStore(PINS_KEY, [...state.pins])
  } catch {
    toast("Could not load shared pins; using browser pins.", "error")
  }
}

let pinsWrite = Promise.resolve()

function persistPins(add = [], remove = []) {
  writeStore(PINS_KEY, [...state.pins])
  if (!add.length && !remove.length) return pinsWrite
  pinsWrite = pinsWrite.then(() => api("/web/pins", {
    method: "POST",
    body: JSON.stringify({ add, remove }),
  })).catch(() => {
    toast("Could not save shared pins.", "error")
  })
  return pinsWrite
}

function togglePin(sessionID) {
  if (!sessionID) return
  const session = state.sessions.find((item) => item.id === sessionID)
  if (session?.parentID) {
    toast("Pin a root session.", "error")
    return
  }
  if ((state.archivedSessions || []).some((item) => item.id === sessionID)) {
    toast("Restore the session before you pin it.", "error")
    return
  }
  const pinned = !state.pins.has(sessionID)
  if (!pinned) {
    state.pins.delete(sessionID)
    toast("Session unpinned")
  } else {
    state.pins.add(sessionID)
    toast("Session pinned")
  }
  persistPins(pinned ? [sessionID] : [], pinned ? [] : [sessionID])
  renderSessions()
}

function updateDocumentTitle() {
  document.title = state.unread.size ? `(${state.unread.size}) opencode` : "opencode"
}

function markUnread(sessionID) {
  if (!sessionID || sessionID === state.currentId || state.unread.has(sessionID)) return
  state.unread.add(sessionID)
  updateDocumentTitle()
  renderSessions()
}

function clearUnread(sessionID) {
  if (!state.unread.delete(sessionID)) return
  updateDocumentTitle()
  renderSessions()
}

function loadHistoryStore() {
  const map = readStore(HISTORY_KEY, {})
  state.historyMap = map && typeof map === "object" ? map : {}
}

function historyFor(sessionID) {
  const list = state.historyMap[sessionID]
  return Array.isArray(list) ? list : []
}

function rememberPrompt(text) {
  const sessionID = state.currentId
  const value = String(text ?? "").trim()
  if (!sessionID || !value || value.startsWith("/")) return
  const next = pushHistory(historyFor(sessionID), value, HISTORY_LIMIT)
  state.historyMap[sessionID] = next
  state.history = next
  state.historyIndex = -1
  writeStore(HISTORY_KEY, state.historyMap)
}

function historyStep(delta) {
  const items = state.history || []
  if (!items.length) return false
  if (state.historyIndex === -1) {
    if (delta < 0) return false
    state.historyDraft = $("#input").value
    state.historyIndex = 0
  } else {
    state.historyIndex += delta
  }
  if (state.historyIndex < 0) {
    state.historyIndex = -1
    $("#input").value = state.historyDraft
  } else {
    state.historyIndex = Math.min(state.historyIndex, items.length - 1)
    $("#input").value = items[state.historyIndex]
  }
  autoGrow()
  const input = $("#input")
  input.setSelectionRange(input.value.length, input.value.length)
  closePromptMenu()
  return true
}

function loadStashStore() {
  const map = readStore(STASH_KEY, {})
  state.stashMap = map && typeof map === "object" ? map : {}
}

function stashFor(sessionID) {
  const list = state.stashMap[sessionID]
  return Array.isArray(list) ? list : []
}

function persistStash() {
  writeStore(STASH_KEY, state.stashMap)
}

function stashPrompt() {
  const sessionID = state.currentId
  if (!sessionID) {
    toast("Select a session first.", "error")
    return
  }
  const text = $("#input").value.trim()
  if (!text) {
    toast("Type a prompt to stash.", "error")
    return
  }
  const list = [...stashFor(sessionID), { text, time: Date.now() }]
  state.stashMap[sessionID] = list
  state.stash = list
  persistStash()
  closePromptMenu()
  $("#input").value = ""
  state.mentions = []
  state.skillMentions = []
  renderAttachments()
  autoGrow()
  toast(`Stashed (${list.length})`)
}

function popStash() {
  const sessionID = state.currentId
  if (!sessionID) {
    toast("Select a session first.", "error")
    return
  }
  const list = [...stashFor(sessionID)]
  const entry = list.pop()
  if (!entry) {
    toast("Stash is empty.")
    return
  }
  state.stashMap[sessionID] = list
  state.stash = list
  persistStash()
  const input = $("#input")
  input.value = entry.text
  state.mentions = []
  state.skillMentions = []
  renderAttachments()
  autoGrow()
  input.focus()
  toast("Stash restored")
}

function openStash() {
  if (!state.currentId) {
    toast("Select a session first.", "error")
    return
  }
  renderStash()
  $("#stash-wrap").hidden = false
  $("#stash-list .stash-row")?.focus()
}

function closeStash() {
  $("#stash-wrap").hidden = true
}

function toggleStash() {
  if ($("#stash-wrap").hidden) openStash()
  else closeStash()
}

function renderStash() {
  const list = $("#stash-list")
  if (!state.stash.length) {
    list.innerHTML = `<div class="keys-empty">stash is empty</div>`
    return
  }
  list.innerHTML = state.stash
    .map(
      (entry, index) => `<button class="stash-row" data-stash="${index}">
        <span class="stash-text">${esc(snippet({ text: entry.text }, 140))}</span>
        <span class="stash-meta">${ago(entry.time)}</span>
      </button>`,
    )
    .join("")
}

function restoreStash(index) {
  const entry = state.stash[index]
  if (!entry || !state.currentId) return
  state.stash.splice(index, 1)
  state.stashMap[state.currentId] = state.stash
  persistStash()
  const input = $("#input")
  input.value = entry.text
  state.mentions = []
  state.skillMentions = []
  renderAttachments()
  closeStash()
  autoGrow()
  input.focus()
}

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

function toggleArchivedSessions() {
  state.archivedOpen = !state.archivedOpen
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
