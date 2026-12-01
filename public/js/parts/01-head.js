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
  mentionAt,
  mentionQuery,
  promptPayload,
  promptTime,
  pushHistory,
  rangeUri,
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
  olderProjects: new Set(),
  connected: false,
  stick: true,
  agents: [],
  olderCursor: null,
  loadingOlder: false,
  loadedOlder: false,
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

function baseName(value) {
  if (!value) return ""
  const parts = String(value).split("/").filter(Boolean)
  return parts[parts.length - 1] || String(value)
}

function sessionProjectKey(session) {
  return session?.projectID || session?.location?.directory || "other"
}

function projectLabel(key) {
  const project = state.projectMap.get(key)
  return project?.name || baseName(project?.canonical) || baseName(key) || "other"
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

