/* ----------------------------------- boot ---------------------------------- */

async function boot() {
  wire()
  offerWebAccessSetup()
  loadRecentDirs()
  loadCollapsedSessions()
  loadTabs()
  await loadPins()
  loadHistoryStore()
  loadStashStore()
  updateDocumentTitle()
  state.lastModel = loadLastModel()
  connect()
  try {
    const info = await api("/api/info")
    $("#version").textContent = info.version || ""
  } catch {
    /* ignore */
  }
  loadBackends()
  await loadActive()
  await loadModels()
  await loadLimits()
  await loadCommands()
  await loadSkills()
  await loadProjects()
  if (!state.currentId) await Promise.all([loadAgents(), loadMcp()])
  await loadSessions(true)
  await loadQuestions()
  if (!state.lastModel) {
    const model = currentModel()
    if (model) rememberModel(model)
  }
  updateStatus()
  renderTabs()
}

boot()

if (globalThis.location?.hostname === "127.0.0.1" || globalThis.location?.hostname === "localhost") {
  globalThis.__oc = state
}
