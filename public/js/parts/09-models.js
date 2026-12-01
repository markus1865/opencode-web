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

