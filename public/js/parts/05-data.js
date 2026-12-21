/* ---------------------------------- data ----------------------------------- */

const MESSAGE_PAGE_LIMIT = 200

function allLoadedSessions() {
  return [...state.sessions, ...(state.archivedSessions || [])]
}

function missingParentIDs() {
  const sessions = allLoadedSessions()
  const known = new Set(sessions.map((session) => session.id))
  const missing = new Set()
  for (const session of sessions) {
    if (!session.parentID || known.has(session.parentID)) continue
    if (state.missingParents.has(session.parentID)) continue
    missing.add(session.parentID)
  }
  return [...missing]
}

async function loadMissingParents() {
  for (let pass = 0; pass < 5; pass += 1) {
    const missing = missingParentIDs()
    if (!missing.length) return
    let added = 0
    const parents = await Promise.all(
      missing.map(async (id) => {
        try {
          const body = await api(`/api/session/${id}`)
          return body.data || body
        } catch (error) {
          if (/^404\b/.test(error.message)) state.missingParents.add(id)
          return null
        }
      }),
    )
    for (const parent of parents) {
      if (!parent?.id) continue
      if (allLoadedSessions().some((session) => session.id === parent.id)) continue
      const list = parent.time?.archived != null ? state.archivedSessions : state.sessions
      list.push(parent)
      added += 1
    }
    if (!added) return
  }
}

async function sessionWindow(archived, limit) {
  let url = `/api/session?limit=${limit + 1}&order=desc&archived=${archived}`
  const sessions = new Map()
  const cursors = new Set()
  let more = false
  while (url) {
    const body = await api(url, { headers: { "x-opencode-web-session-window": "1" } })
    const page = body.data || []
    for (const session of page) sessions.set(session.id, session)
    if (typeof body.more === "boolean") {
      more = body.more
      break
    }
    const cursor = body.cursor?.next
    if (!cursor || !page.length) break
    if (sessions.size > limit) {
      more = true
      break
    }
    if (cursors.has(cursor)) throw new Error("Session pagination did not advance")
    cursors.add(cursor)
    url = `/api/session?limit=${Math.min(limit + 1 - sessions.size, 1000)}&cursor=${encodeURIComponent(cursor)}`
  }
  const list = [...sessions.values()]
  return { sessions: list.slice(0, limit), more: more || list.length > limit }
}

// Refresh the window from the start because merged backends have independent cursors.
async function loadMoreSessions(group) {
  const page = state.sessionPages[group]
  if (!page || page.loading || !page.more) return
  const previous = page.limit
  page.limit += config.sessionPageSize
  page.loading = true
  renderSessions()
  const result = await loadSessions(false)
  if (result === false) {
    page.limit = previous
    toast("Could not load more sessions", "error")
  }
  page.loading = false
  renderSessions()
}

async function loadSessions(select = true) {
  const token = ++state.sessionLoadToken
  try {
    const active = await sessionWindow(false, state.sessionPages.active.limit)
    let archived
    try {
      archived = await sessionWindow(true, state.sessionPages.archived.limit)
    } catch (error) {
      if (state.sessionPages.archived.loading) throw error
      /* archived sessions may not be available on older servers */
    }
    if (token !== state.sessionLoadToken) return null
    state.sessions = active.sessions.filter((session) => backendEnabled(sessionBackend(session.id)))
    state.sessionPages.active.more = active.more
    reconcileModelOverrides(state.sessions)
    if (archived) {
      state.archivedSessions = archived.sessions.filter((session) => backendEnabled(sessionBackend(session.id)))
      state.sessionPages.archived.more = archived.more
    }
    await loadMissingParents()
    if (token !== state.sessionLoadToken) return null
    seedRecentDirs(state.sessions)
    if (
      state.currentId &&
      !state.sessions.some((session) => session.id === state.currentId) &&
      !state.archivedSessions.some((session) => session.id === state.currentId)
    ) {
      try {
        const current = await api(`/api/session/${state.currentId}`)
        const session = current.data || current
        if (session?.id) {
          if (session.time?.archived != null) state.archivedSessions.unshift(session)
          else state.sessions.unshift(session)
        }
      } catch {
        /* the session may be gone */
      }
    }
    renderSessions()
    if (select) {
      const id =
        state.currentId &&
        [...state.sessions, ...state.archivedSessions].some((session) => session.id === state.currentId)
          ? state.currentId
          : state.sessions[0]?.id
      if (id) await selectSession(id)
    } else if (
      state.currentId &&
      !state.sessions.some((session) => session.id === state.currentId) &&
      !state.archivedSessions.some((session) => session.id === state.currentId) &&
      state.sessions[0]
    ) {
      await selectSession(state.sessions[0].id)
    }
    return true
  } catch (error) {
    if (select) toast(error.message, "error")
    return false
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

async function loadModels(directory = currentSession()?.location?.directory || state.recentDirs?.[0]) {
  const token = ++state.modelLoadToken
  try {
    const body = await api(`/api/model${locationQuery(directory)}`)
    if (token !== state.modelLoadToken) return
    const list = body.data || body
    if (!Array.isArray(list)) return
    state.modelList = selectableModels(list).sort(compareModels)
    state.models.clear()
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

async function loadSkills(directory = currentSession()?.location?.directory || state.recentDirs[0]) {
  const location = directory || ""
  const token = ++state.skillLoadToken
  if (state.skillDirectory !== location) state.skills = []
  state.skillDirectory = location
  try {
    const params = new URLSearchParams()
    if (location) params.set("location[directory]", location)
    const body = await api(`/api/skill${params.toString() ? `?${params}` : ""}`)
    if (token !== state.skillLoadToken) return []
    const list = body.data || body
    state.skills = (Array.isArray(list) ? list : [])
      .filter((skill) => typeof skill?.id === "string" && skill.id)
      .map((skill) => ({
        id: skill.id,
        name: skill.name || skill.id,
        description: skill.description || "",
        autoinvoke: skill.autoinvoke !== false,
        path: skill.path,
      }))
  } catch {
    if (token !== state.skillLoadToken) return []
    state.skills = []
  }
  if (!$("#skills-wrap").hidden) renderSkillPicker()
  return state.skills
}

async function loadQuestions() {
  const revision = state.questionRevision || 0
  try {
    // The server scopes these lists to one directory, so ask for every directory with a session.
    const known = allLoadedSessions()
    const directories = [...new Set(known.map((session) => session.location?.directory).filter(Boolean))]
    if (!directories.length) directories.push("")
    const results = await Promise.all(
      directories.map(async (directory) => {
        try {
          const query = locationQuery(directory)
          const [permissions, forms] = await Promise.all([
            api(`/api/permission/request${query}`),
            api(`/api/form${query}`),
          ])
          return { directory, permissions: permissions.data || [], forms: forms.data || [] }
        } catch {
          return { directory, failed: true }
        }
      }),
    )
    // A newer event is more authoritative than an in-flight snapshot.
    if (revision !== (state.questionRevision || 0)) return
    if (results.every((result) => result.failed)) return
    const questions = new Set()
    for (const result of results) {
      if (result.failed) continue
      for (const request of result.permissions) if (request.sessionID) questions.add(request.sessionID)
      for (const form of result.forms) {
        if (form.sessionID && (!form.state || form.state.status === "pending")) questions.add(form.sessionID)
      }
    }
    // A failed directory keeps its last known questions.
    const failed = new Set(results.filter((result) => result.failed).map((result) => result.directory))
    for (const id of state.questions) {
      const session = known.find((item) => item.id === id)
      if (session && failed.has(session.location?.directory)) questions.add(id)
    }
    if (state.currentId && (state.permissions.length || state.forms.length)) questions.add(state.currentId)
    // Keep event arrival order so the workbar can jump to the latest pending session.
    state.questions = new Set([
      ...[...state.questions].filter((id) => questions.has(id)),
      ...questions,
    ])
  } catch {
    /* keep the last known set */
  }
  renderSessions()
  updateStatus()
}

async function fetchMessagePage(sessionID, cursor) {
  const params = new URLSearchParams({ limit: String(MESSAGE_PAGE_LIMIT) })
  if (cursor) params.set("cursor", cursor)
  else params.set("order", "desc")
  const body = await api(`/api/session/${sessionID}/message?${params}`)
  const messages = body.data || []
  const more = messages.length >= MESSAGE_PAGE_LIMIT
  return { messages, cursor: more ? body.cursor?.next || null : null }
}

async function loadMessages(sessionID) {
  const token = ++state.loadToken
  try {
    const page = await fetchMessagePage(sessionID, null)
    if (token !== state.loadToken || state.currentId !== sessionID) return
    const fresh = page.messages.slice().reverse()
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
      state.olderCursor = page.cursor
    }
    const lastUser = [...state.messages].reverse().find((message) => message.type === "user")
    if (lastUser) state.lastUser = lastUser
    renderTimeline()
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
  if (!sessionID || !cursor || state.loadingOlder) return false
  const anchor = timelineAnchor()
  state.loadingOlder = true
  renderTimeline(false, anchor)
  try {
    const page = await fetchMessagePage(sessionID, cursor)
    if (state.currentId !== sessionID) return false
    const older = page.messages.slice().reverse()
    const ids = new Set(state.messages.map((message) => message.id))
    state.messages = [...older.filter((message) => !ids.has(message.id)), ...state.messages]
    state.olderCursor = page.cursor
    state.loadedOlder = true
    return true
  } catch (error) {
    toast(error.message, "error")
    return false
  } finally {
    state.loadingOlder = false
    if (state.currentId === sessionID) {
      state.stick = false
      renderTimeline(false, anchor)
    }
  }
}

function locationQuery(directory) {
  const params = new URLSearchParams()
  if (directory) params.set("location[directory]", directory)
  return params.toString() ? `?${params}` : ""
}

async function loadAgents(directory = currentSession()?.location?.directory || state.recentDirs[0]) {
  const location = directory || ""
  const token = ++state.agentLoadToken
  const sessionID = state.currentId
  const activeDirectory = currentSession()?.location?.directory
  const isCurrent = () =>
    token === state.agentLoadToken && sessionID === state.currentId &&
    activeDirectory === currentSession()?.location?.directory
  if (state.agentDirectory !== location) {
    state.agents = []
    if (!$("#agent-menu").hidden) renderAgentMenu()
    updateHeader()
  }
  state.agentDirectory = location
  try {
    const body = await api(`/api/agent${locationQuery(location)}`)
    if (!isCurrent()) return []
    const list = body.data || body
    state.agents = (Array.isArray(list) ? list : []).filter(
      (agent) =>
        typeof agent?.id === "string" && agent.id && !agent.hidden &&
        (!agent.mode || agent.mode === "primary" || agent.mode === "all"),
    )
  } catch {
    if (!isCurrent()) return []
    state.agents = []
  }
  if (!$("#agent-menu").hidden) renderAgentMenu()
  updateHeader()
  return state.agents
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

async function loadProjects() {
  try {
    const body = await api("/api/project?archived=false")
    const list = body.data || body
    if (!Array.isArray(list)) return
    state.projects = list
    state.projectMap = new Map(list.map((project) => [project.id, project]))
    renderSessions()
  } catch {
    /* keep the last known list */
  }
}

async function loadVcs() {
  const directory = currentSession()?.location?.directory
  if (!directory) {
    state.vcs = null
    renderVcs()
    return
  }
  try {
    const body = await api(`/api/vcs${locationQuery(directory)}`)
    state.vcs = body.data || body
  } catch {
    state.vcs = null
  }
  renderVcs()
}

function renderVcs() {
  const pill = $("#branch-pill")
  const branch = state.vcs?.branch?.current
  if (!branch) {
    pill.hidden = true
    return
  }
  const fallback = state.vcs.branch.default ? ` · default ${state.vcs.branch.default}` : ""
  const provider = state.vcs.provider ? ` · ${state.vcs.provider}` : ""
  pill.hidden = false
  pill.textContent = `⎇ ${branch}`
  pill.title = `Branch ${branch}${fallback}${provider}`
}

async function vcsBaseLabel() {
  const directory = currentSession()?.location?.directory
  if (!directory) return ""
  try {
    const body = await api(`/api/vcs/base${locationQuery(directory)}`)
    const base = body.data || body
    return base?.name ? `base ${base.name}` : ""
  } catch {
    return ""
  }
}

async function loadWorktrees() {
  const projectID = currentSession()?.projectID
  if (!projectID) {
    state.worktrees = []
    renderWorktrees()
    return
  }
  try {
    const body = await api(`/api/worktree?projectID=${encodeURIComponent(projectID)}`)
    const list = body.data || body
    state.worktrees = Array.isArray(list) ? list : []
  } catch {
    state.worktrees = []
  }
  renderWorktrees()
}

function renderWorktrees() {
  const section = $("#worktree-section")
  const projectID = currentSession()?.projectID
  if (!projectID) {
    section.hidden = true
    return
  }
  section.hidden = false
  const current = currentSession()?.location?.directory
  const rows = state.worktrees.filter((worktree) => worktree.directory !== current)
  const list = $("#worktree-list")
  list.innerHTML =
    rows
      .map(
        (worktree) => `<div class="worktree-item">
          <button class="worktree-dir" data-worktree="${esc(worktree.directory)}" title="${esc(worktree.directory)}">
            <span class="worktree-name">${esc(baseName(worktree.directory))}</span>
            <span class="worktree-path">${esc(worktree.directory)}</span>
          </button>
          <button class="worktree-remove" data-worktree-remove="${esc(worktree.directory)}" title="Remove worktree">×</button>
        </div>`,
      )
      .join("") || `<div class="dir-empty">no other worktrees</div>`
}

async function refreshWorktrees() {
  const projectID = currentSession()?.projectID
  if (!projectID) return
  try {
    await api("/api/worktree/refresh", {
      method: "POST",
      body: JSON.stringify({ projectID }),
    })
  } catch (error) {
    toast(error.message, "error")
  }
  await loadWorktrees()
}

async function refreshSession(sessionID) {
  if (!sessionID) return
  try {
    const body = await api(`/api/session/${sessionID}`)
    const fresh = body.data || body
    const index = state.sessions.findIndex((item) => item.id === sessionID)
    if (index !== -1 && fresh?.id) state.sessions[index] = { ...state.sessions[index], ...fresh }
    if (fresh?.id) reconcileModelOverrides([fresh])
    if (sessionID === state.currentId) {
      if (fresh?.id && fresh.location?.directory !== state.agentDirectory) {
        await loadAgents(fresh.location?.directory)
        if (sessionID !== state.currentId) return
      }
      state.revert = fresh?.revert || null
      renderUndo()
      renderTabs()
      updateHeader()
      updateStatus()
    }
  } catch {
    /* ignore */
  }
}

const questionLoads = new Map()
const questionLoadTokens = new Map()

async function loadQuestionItems(sessionID, kind, path) {
  const key = `${sessionID}:${kind}`
  const token = Symbol()
  questionLoadTokens.set(key, token)
  questionLoads.set(sessionID, (questionLoads.get(sessionID) || 0) + 1)
  let loaded = false
  try {
    const body = await api(path)
    if (state.currentId !== sessionID || questionLoadTokens.get(key) !== token) return
    state[kind] =
      kind === "forms"
        ? (body.data || []).filter((form) => !form.state || form.state.status === "pending")
        : body.data || []
    loaded = true
  } catch {
    /* keep the last known pending state */
  } finally {
    if (questionLoadTokens.get(key) === token) questionLoadTokens.delete(key)
    const remaining = questionLoads.get(sessionID) - 1
    if (remaining) questionLoads.set(sessionID, remaining)
    else questionLoads.delete(sessionID)
    if (state.currentId === sessionID && loaded) renderQuestions(remaining === 0)
  }
}

function loadPermissions(sessionID) {
  return loadQuestionItems(sessionID, "permissions", `/api/session/${sessionID}/permission`)
}

function loadForms(sessionID) {
  return loadQuestionItems(sessionID, "forms", `/api/session/${sessionID}/form`)
}

async function selectSession(sessionID) {
  if (!sessionID || !backendEnabled(sessionBackend(sessionID))) return
  stopDirEdit()
  closeModelMenu()
  closeEffortMenu()
  closeSessionMenu()
  closePromptMenu()
  closeBtw()
  closeStash()
  state.mentions = []
  state.skillMentions = []
  const token = ++state.selectToken
  state.currentId = sessionID
  if (backendChoice() && state.backend !== sessionBackend(sessionID)) {
    state.backend = sessionBackend(sessionID)
    localStorage.setItem("ocweb.backend", state.backend)
  }
  localStorage.setItem("ocweb.session", sessionID)
  openTab(sessionID)
  clearUnread(sessionID)
  let target =
    state.sessions.find((item) => item.id === sessionID) ||
    state.archivedSessions.find((item) => item.id === sessionID)
  if (!target) {
    try {
      const body = await api(`/api/session/${sessionID}`)
      target = body.data || body
      if (target?.id) {
        if (target.time?.archived != null) {
          if (!state.archivedSessions.some((item) => item.id === target.id)) {
            state.archivedSessions.unshift(target)
          }
        } else if (!state.sessions.some((item) => item.id === target.id)) {
          state.sessions.unshift(target)
        }
      }
    } catch {
      target = null
    }
  }
  if (token !== state.selectToken) return
  if (target?.parentID && state.collapsedSessions.has(target.parentID)) {
    state.collapsedSessions.delete(target.parentID)
    persistCollapsedSessions()
  }
  const rootId = target?.parentID || sessionID
  if (target && !state.pins.has(rootId) && !recentRootIds().has(rootId)) state.olderOpen = true
  if (target?.time?.archived != null) state.archivedOpen = true
  state.messages = []
  state.olderCursor = null
  state.loadedOlder = false
  state.loadingOlder = false
  state.rowHeights = new Map()
  state.renderedRange = null
  state.renderedRows = []
  state.renderedHeights = []
  state.queueItems = []
  state.revert = target?.revert || null
  state.undoText = ""
  state.lastUser = null
  state.history = historyFor(sessionID)
  state.historyIndex = -1
  state.historyDraft = ""
  state.stash = stashFor(sessionID)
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
  renderQueue()
  renderUndo()
  updateHeader()
  updateStatus()
  // Empty cards while loading must not clear this session's known pending state.
  renderQuestions(false)
  const session =
    state.sessions.find((item) => item.id === sessionID) ||
    state.archivedSessions.find((item) => item.id === sessionID)
  await Promise.all([
    loadMessages(sessionID),
    loadPermissions(sessionID),
    loadForms(sessionID),
    loadCommands(session?.location?.directory),
    loadSkills(session?.location?.directory),
    loadAgents(session?.location?.directory),
    loadModels(session?.location?.directory),
    loadMcp(),
    loadQueue(sessionID),
    loadVcs(),
    loadLastUser(sessionID),
  ])
  if (token !== state.selectToken) return
  updateHeader()
  renderTabs()
  revealQuestion()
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

async function refreshConfiguration() {
  const directory = currentSession()?.location?.directory
  await Promise.all([
    refreshModels(directory),
    loadCommands(directory),
    loadSkills(directory),
    loadAgents(directory),
    loadMcp(),
    loadLimits(),
  ])
  if (!state.currentId) return
  await Promise.all([
    refreshSession(state.currentId),
    loadPermissions(state.currentId),
    loadForms(state.currentId),
  ])
  loadQuestions()
}

async function reloadConfig() {
  try {
    await api("/api/location/reload", { method: "POST" })
  } catch (error) {
    toast(error.message, "error")
    return
  }
  await refreshConfiguration()
  toast("Config reloaded")
}
