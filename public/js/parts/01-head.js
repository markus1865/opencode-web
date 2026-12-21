import {
  addRecentDir,
  ago,
  clampSidebarWidth,
  compareModels,
  contextMeter,
  effortLabel,
  effortOptions,
  escapeHtml as esc,
  filterPalette,
  fmtNum,
  formatDuration,
  fullStamp,
  imageTag,
  indexAtOffset,
  markdown,
  mediaUrl,
  mentionAt,
  mentionQuery,
  mentionToken,
  offsetAt,
  promptPayload,
  promptTime,
  pushHistory,
  rangeUri,
  runBlockedReason,
  selectableModels,
  shouldNotify,
  skillMention,
  snippet,
  sortByPrompted,
  stamp,
  thinkbarState,
  titleCase,
  visibleRange,
  workbarState,
} from "/lib.js"
import { config } from "/config.js"

const $ = (selector) => document.querySelector(selector)

const state = {
  sessions: [],
  archivedSessions: [],
  sessionPages: {
    active: { limit: config.sessionPageSize, more: false, loading: false },
    archived: { limit: config.sessionPageSize, more: false, loading: false },
  },
  sessionLoadToken: 0,
  missingParents: new Set(),
  currentId: (() => {
    const id = localStorage.getItem("ocweb.session")
    if (!id) return null
    return (id.startsWith("cop_") ? config.copilotEnabled : config.opencodeEnabled) ? id : null
  })(),
  tabs: [],
  closedTabs: [],
  pins: new Set(),
  unread: new Set(),
  queueItems: [],
  history: [],
  historyIndex: -1,
  historyDraft: "",
  historyMap: {},
  stash: [],
  stashMap: {},
  projects: [],
  projectMap: new Map(),
  worktrees: [],
  vcs: null,
  revert: null,
  undoText: "",
  lastUser: null,
  btwText: "",
  messages: [],
  models: new Map(),
  modelList: [],
  modelLoadToken: 0,
  modelTimer: null,
  limits: null,
  questions: new Set(),
  modelOverrides: new Map(),
  questionRevision: 0,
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
  skillDirectory: null,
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
  searchAncestors: null,
  recentDirs: [],
  lastModel: null,
  collapsedSessions: new Set(),
  selectedSessions: new Set(),
  selectionAnchor: null,
  olderOpen: false,
  archivedOpen: false,
  connected: false,
  stick: true,
  agents: [],
  agentDirectory: null,
  agentLoadToken: 0,
  awayMode: ["off", "safe", "risky"].includes(localStorage.getItem("ocweb.awayMode"))
    ? localStorage.getItem("ocweb.awayMode")
    : "off",
  olderCursor: null,
  loadingOlder: false,
  loadedOlder: false,
  rowHeights: new Map(),
  renderedRange: null,
  renderedRows: [],
  renderedHeights: [],
  mcp: [],
  todosOpen: true,
  backend: localStorage.getItem("ocweb.backend") === "copilot" ? "copilot" : "opencode",
  backendEnabled: { opencode: config.opencodeEnabled, copilot: config.copilotEnabled },
  opencode: { available: true },
  copilot: { available: false, connected: false, permissionMode: "ask" },
}

const COPILOT_PROVIDER = "copilot-cli"

function sessionBackend(sessionID) {
  return String(sessionID || "").startsWith("cop_") ? "copilot" : "opencode"
}

function modelBackend(model) {
  return model?.providerID === COPILOT_PROVIDER ? "copilot" : "opencode"
}

function backendEnabled(backend) {
  return (backend === "opencode" || backend === "copilot") && state.backendEnabled?.[backend] !== false
}

function backendAvailable(backend) {
  if (!backendEnabled(backend)) return false
  if (backend === "copilot") return Boolean(state.copilot?.available)
  return backend === "opencode" && state.opencode?.available !== false
}

// The choice appears only when both backends can run. One backend needs no choice.
function backendChoice() {
  return backendAvailable("opencode") && backendAvailable("copilot")
}

function usableBackend() {
  if (state.backend && backendAvailable(state.backend)) return state.backend
  if (backendAvailable("opencode")) return "opencode"
  return backendAvailable("copilot") ? "copilot" : null
}

// The open session decides the backend. Without a session, the choice for new sessions applies.
function activeBackend() {
  // A cop_ session is a Copilot session even before /web/backends answers.
  if (state.currentId) return sessionBackend(state.currentId)
  return backendChoice() ? state.backend : usableBackend()
}

function backendModels() {
  const backend = activeBackend()
  return state.modelList.filter((model) => modelBackend(model) === backend)
}

/* --------------------------------- helpers --------------------------------- */

function modelName(model) {
  if (!model) return ""
  const key = `${model.providerID}/${model.id}`
  return state.models.get(key) || key
}

function sameModel(a, b) {
  return (
    a?.id === b?.id &&
    a?.providerID === b?.providerID &&
    (a?.variant || "default") === (b?.variant || "default")
  )
}

function setModelOverride(sessionID, ref) {
  if (!sessionID) return
  const session = state.sessions.find((item) => item.id === sessionID)
  if (session) session.model = ref
  state.modelOverrides.set(sessionID, { ref, at: Date.now() })
}

// A session fetch that started before the switch can return the old model. Keep the
// chosen model until the server reports it, and give up after a while.
function reconcileModelOverrides(sessions) {
  for (const session of sessions || []) {
    const override = state.modelOverrides.get(session?.id)
    if (!override) continue
    if (sameModel(session.model, override.ref) || Date.now() - override.at > 15000) {
      state.modelOverrides.delete(session.id)
    }
  }
}

function currentModel() {
  const override = state.modelOverrides?.get(state.currentId)
  if (override) return override.ref
  const session =
    state.sessions.find((item) => item.id === state.currentId) ||
    (state.archivedSessions || []).find((item) => item.id === state.currentId)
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

function baseName(value) {
  if (!value) return ""
  const parts = String(value).split("/").filter(Boolean)
  return parts[parts.length - 1] || String(value)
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

/* ---------------------------------- menus ---------------------------------- */

function menuButtons(container, selector = "button") {
  return [...container.querySelectorAll(selector)].filter(
    (button) => !button.disabled && !button.closest("[hidden]"),
  )
}

function handleMenuKeys(event, close) {
  const buttons = menuButtons(event.currentTarget)
  if (!buttons.length) return
  const index = buttons.indexOf(document.activeElement)
  const focus = (next) => {
    event.preventDefault()
    buttons[next].focus()
  }
  if (event.key === "ArrowDown") {
    focus(index === -1 ? 0 : (index + 1) % buttons.length)
    return
  }
  if (event.key === "ArrowUp") {
    focus(index === -1 ? buttons.length - 1 : (index - 1 + buttons.length) % buttons.length)
    return
  }
  if (event.key === "Home") {
    focus(0)
    return
  }
  if (event.key === "End") {
    focus(buttons.length - 1)
    return
  }
  if (event.key === "Enter") {
    if (index === -1) return
    event.preventDefault()
    buttons[index].click()
    return
  }
  if (event.key === "Escape") {
    event.preventDefault()
    event.stopPropagation()
    close()
  }
}

