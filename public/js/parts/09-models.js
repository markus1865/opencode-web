/* ---------------------------------- models --------------------------------- */

let modelIndex = 0

function modelSearchMatches() {
  const query = $("#model-search").value.trim().toLowerCase()
  return backendModels().filter((model) => {
    if (!query) return true
    return [model.name, model.id, model.providerID].some((value) =>
      String(value || "").toLowerCase().includes(query),
    )
  })
}

function renderModelMenu() {
  const list = $("#model-list")
  const current = currentModel()
  const models = modelSearchMatches()
  if (!models.length) {
    modelIndex = 0
    list.innerHTML = `<div class="model-empty">no models</div>`
    return
  }
  modelIndex = Math.min(modelIndex, models.length - 1)
  list.innerHTML = models
    .map((model, index) => {
      const selected = current?.providerID === model.providerID && current?.id === model.id
      const classes = ["model-item"]
      if (selected) classes.push("current")
      if (index === modelIndex) classes.push("active")
      return `<button class="${classes.join(" ")}" data-index="${index}" data-provider="${esc(
        model.providerID,
      )}" data-id="${esc(model.id)}">
        <span class="model-check">${selected ? "✓" : ""}</span>
        <span class="model-name">${esc(model.name || model.id)}</span>
        <span class="model-provider">${esc(model.providerID)}</span>
      </button>`
    })
    .join("")
  list.querySelector(".model-item.active")?.scrollIntoView({ block: "nearest" })
}

async function refreshModels(directory = currentSession()?.location?.directory || state.recentDirs?.[0]) {
  await loadModels(directory)
  updateHeader()
  updateStatus()
  if (!$("#model-menu").hidden) renderModelMenu()
}

function scheduleModelRefresh(delay = 200) {
  clearTimeout(state.modelTimer)
  state.modelTimer = setTimeout(() => {
    state.modelTimer = null
    refreshModels()
  }, delay)
}

function openModelMenu() {
  if (!state.currentId) return
  closeEffortMenu()
  closeAgentMenu()
  $("#model-search").value = ""
  const current = currentModel()
  const index = backendModels().findIndex(
    (model) => model.providerID === current?.providerID && model.id === current?.id,
  )
  modelIndex = index < 0 ? 0 : index
  $("#model-menu").hidden = false
  renderModelMenu()
  $("#model-search").focus()
  refreshModels()
}

function resetModelSearch() {
  modelIndex = 0
  renderModelMenu()
}

function moveModelSelection(step) {
  const models = modelSearchMatches()
  if (!models.length) return
  modelIndex = (modelIndex + step + models.length) % models.length
  renderModelMenu()
}

function selectActiveModel() {
  const models = modelSearchMatches()
  const model = models[Math.min(modelIndex, models.length - 1)]
  if (model) selectModel(model.providerID, model.id)
}

function handleModelSearchKeys(event) {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault()
    moveModelSelection(event.key === "ArrowDown" ? 1 : -1)
    return
  }
  if (event.key === "Enter") {
    event.preventDefault()
    selectActiveModel()
    return
  }
  if (event.key === "Escape") {
    event.preventDefault()
    event.stopPropagation()
    closeModelMenu()
    $("#model-pill").focus()
  }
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
  const model = backendModels().find((item) => item.providerID === providerID && item.id === id)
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
    setModelOverride(state.currentId, ref)
    rememberModel(ref)
    updateHeader()
    updateStatus()
    closeModelMenu()
    toast(`Model: ${model.name || id}`)
    focusPrompt()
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
  if (!state.currentId) {
    toast("Open a session before choosing reasoning effort.")
    return
  }
  const model = currentModel()
  if (!model) {
    toast("Select a model before choosing reasoning effort.")
    return
  }
  if (!modelVariants(model).length) {
    toast("Reasoning effort is unavailable for the current model.")
    return
  }
  closeModelMenu()
  closeAgentMenu()
  renderEffortMenu()
  const menu = $("#effort-menu")
  menu.hidden = false
  const current = menu.querySelector(".current") || menu.querySelector("button")
  current?.focus()
}

function closeEffortMenu() {
  const menu = $("#effort-menu")
  if (menu.contains(document.activeElement)) $("#effort-pill").focus()
  menu.hidden = true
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
    setModelOverride(state.currentId, ref)
    rememberModel(ref)
    updateHeader()
    closeEffortMenu()
    toast(`Effort: ${effortLabel(variant)}`)
    focusPrompt()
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
  const menu = $("#agent-menu")
  const focusedID = menu.contains(document.activeElement) ? document.activeElement?.dataset?.agent : null
  const active = currentAgent()
  menu.innerHTML = state.agents
    .map(
      (agent) => `<button class="effort-item ${agent.id === active ? "current" : ""}" data-agent="${esc(
        agent.id,
      )}" title="${esc(agent.description || "")}">
        <span class="effort-check">${agent.id === active ? "✓" : ""}</span>
        <span>${esc(agent.name || titleCase(agent.id))}</span>
      </button>`,
    )
    .join("")
  if (focusedID) {
    const focused = [...menu.querySelectorAll("[data-agent]")].find((button) => button.dataset.agent === focusedID)
    const target = focused || menu.querySelector(".current") || menu.querySelector("button") || $("#agent-pill")
    target.focus()
  }
}

function openAgentMenu() {
  if (!state.currentId) return
  closeModelMenu()
  closeEffortMenu()
  renderAgentMenu()
  const menu = $("#agent-menu")
  menu.hidden = false
  const current = menu.querySelector(".current") || menu.querySelector("button")
  current?.focus()
  loadAgents()
}

function closeAgentMenu() {
  const menu = $("#agent-menu")
  if (menu.contains(document.activeElement)) $("#agent-pill").focus()
  menu.hidden = true
}

function toggleAgentMenu() {
  if ($("#agent-menu").hidden) openAgentMenu()
  else closeAgentMenu()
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
    focusPrompt()
  } catch (error) {
    toast(error.message, "error")
  }
}

/* ------------------------------- away modes -------------------------------- */

const AWAY_MODES = ["off", "safe", "risky"]
const AWAY_MODE_DETAILS = {
  off: "No extra prompt guidance.",
  safe: "Conservative choices within the request.",
  risky: "Broader reversible changes within the request.",
}

function renderAwayMode() {
  const pill = $("#away-mode-pill")
  const mode = AWAY_MODES.includes(state.awayMode) ? state.awayMode : "off"
  pill.textContent = `away: ${mode}`
  pill.dataset.mode = mode
  pill.title = `Away mode: ${mode}. Prompt guidance only; OpenCode permissions and questions still apply. (Alt+Y)`
}

function renderAwayModeMenu() {
  const menu = $("#away-mode-menu")
  const focusedMode = menu.contains(document.activeElement) ? document.activeElement?.dataset?.awayMode : null
  menu.innerHTML = AWAY_MODES.map(
    (mode) => `<button class="effort-item ${mode === state.awayMode ? "current" : ""}" data-away-mode="${mode}" aria-pressed="${mode === state.awayMode}" title="${esc(
      AWAY_MODE_DETAILS[mode],
    )}">
      <span class="effort-check">${mode === state.awayMode ? "✓" : ""}</span>
      <span class="away-mode-option">
        <span>${mode === "off" ? "off" : `${mode} away`}</span>
        <span class="away-mode-detail">${esc(AWAY_MODE_DETAILS[mode])}</span>
      </span>
    </button>`,
  ).join("") + `<div class="away-mode-note">Permissions and OpenCode forms still need you.</div>`
  if (focusedMode) {
    const focused = [...menu.querySelectorAll("[data-away-mode]")].find((button) => button.dataset.awayMode === focusedMode)
    const target = focused || menu.querySelector(".current") || menu.querySelector("button")
    target?.focus()
  }
}

function openAwayModeMenu() {
  closeCopilotPermissionMenu()
  closeAgentMenu()
  closeModelMenu()
  closeEffortMenu()
  renderAwayModeMenu()
  const menu = $("#away-mode-menu")
  menu.hidden = false
  $("#away-mode-pill").setAttribute("aria-expanded", "true")
  menu.querySelector(".current")?.focus()
}

function closeAwayModeMenu() {
  const menu = $("#away-mode-menu")
  if (menu.contains(document.activeElement)) $("#away-mode-pill").focus()
  menu.hidden = true
  $("#away-mode-pill").setAttribute("aria-expanded", "false")
}

function toggleAwayModeMenu() {
  if ($("#away-mode-menu").hidden) openAwayModeMenu()
  else closeAwayModeMenu()
}

function selectAwayMode(mode) {
  if (!AWAY_MODES.includes(mode)) return
  state.awayMode = mode
  localStorage.setItem("ocweb.awayMode", mode)
  renderAwayMode()
  closeAwayModeMenu()
  toast(`Away mode: ${mode}`)
  focusPrompt()
}

function cycleAwayMode() {
  const current = AWAY_MODES.indexOf(state.awayMode)
  selectAwayMode(AWAY_MODES[(current + 1) % AWAY_MODES.length])
}

/* --------------------------- Copilot permissions --------------------------- */

const COPILOT_PERMISSION_MODES = ["ask", "reads", "edits", "all"]
const COPILOT_PERMISSION_DETAILS = {
  ask: "Ask for every tool call.",
  reads: "Allow reading, searching and thinking.",
  edits: "Also allow edits and moves. Shell, deletes and web still ask.",
  all: "Allow every tool call, including shell commands.",
}

function copilotPermissionMode() {
  return COPILOT_PERMISSION_MODES.includes(state.copilot?.permissionMode) ? state.copilot.permissionMode : "ask"
}

function renderCopilotPermission() {
  const pill = $("#allow-pill")
  const visible = activeBackend() === "copilot" && backendAvailable("copilot")
  if (!visible) closeCopilotPermissionMenu()
  pill.hidden = !visible
  const mode = copilotPermissionMode()
  pill.textContent = `allow: ${mode}`
  pill.dataset.mode = mode
  pill.title = `Copilot CLI permissions: ${mode}. ${COPILOT_PERMISSION_DETAILS[mode]} Applies to all Copilot sessions. (Alt+G)`
}

function renderCopilotPermissionMenu() {
  const menu = $("#allow-menu")
  const current = copilotPermissionMode()
  menu.innerHTML = COPILOT_PERMISSION_MODES.map(
    (mode) => `<button class="effort-item ${mode === current ? "current" : ""}" data-allow-mode="${mode}" aria-pressed="${mode === current}" title="${esc(
      COPILOT_PERMISSION_DETAILS[mode],
    )}">
      <span class="effort-check">${mode === current ? "✓" : ""}</span>
      <span class="away-mode-option">
        <span>${mode}</span>
        <span class="away-mode-detail">${esc(COPILOT_PERMISSION_DETAILS[mode])}</span>
      </span>
    </button>`,
  ).join("") + `<div class="away-mode-note">Remembered for new sessions. Needs Copilot CLI.</div>`
}

function openCopilotPermissionMenu() {
  if ($("#allow-pill").hidden) return
  closeAgentMenu()
  closeModelMenu()
  closeEffortMenu()
  closeAwayModeMenu()
  renderCopilotPermissionMenu()
  const menu = $("#allow-menu")
  menu.hidden = false
  $("#allow-pill").setAttribute("aria-expanded", "true")
  menu.querySelector(".current")?.focus()
}

function closeCopilotPermissionMenu() {
  const menu = $("#allow-menu")
  if (menu.contains(document.activeElement)) $("#allow-pill").focus()
  menu.hidden = true
  $("#allow-pill").setAttribute("aria-expanded", "false")
}

function toggleCopilotPermissionMenu() {
  if ($("#allow-menu").hidden) openCopilotPermissionMenu()
  else closeCopilotPermissionMenu()
}

async function selectCopilotPermission(mode) {
  if (!COPILOT_PERMISSION_MODES.includes(mode)) return
  closeCopilotPermissionMenu()
  try {
    const body = await api("/web/copilot/permission-mode", { method: "PUT", body: JSON.stringify({ mode }) })
    state.copilot.permissionMode = COPILOT_PERMISSION_MODES.includes(body.mode) ? body.mode : mode
    renderCopilotPermission()
    toast(`Copilot allow: ${state.copilot.permissionMode}`)
    focusPrompt()
  } catch (error) {
    toast(error.message, "error")
  }
}

function cycleCopilotPermission() {
  if ($("#allow-pill").hidden) return
  const current = COPILOT_PERMISSION_MODES.indexOf(copilotPermissionMode())
  return selectCopilotPermission(COPILOT_PERMISSION_MODES[(current + 1) % COPILOT_PERMISSION_MODES.length])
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

