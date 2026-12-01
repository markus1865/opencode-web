/* --------------------------------- events ---------------------------------- */

function handleEvent(event) {
  const data = event.data || {}
  const type = event.type
  const sessionID = data.sessionID
  if (type === "server.connected") {
    setConnected(true)
    loadActive()
    return
  }
  if (type === "project.updated") {
    loadProjects()
    return
  }
  if (type === "worktree.updated") {
    loadWorktrees()
    return
  }
  if (type === "vcs.branch.updated") {
    const directory = data.location?.directory
    if (!directory || directory === currentSession()?.location?.directory) {
      if (state.vcs?.branch) state.vcs.branch.current = data.branch
      renderVcs()
    }
    return
  }
  if (type === "skill.updated") {
    loadSkills(currentSession()?.location?.directory || state.recentDirs[0])
    return
  }
  if (type === "permission.asked") {
    if (sessionID) state.questions.add(sessionID)
    renderSessions()
    updateStatus()
    if (sessionID === state.currentId) loadPermissions(sessionID)
    return
  }
  if (type === "permission.replied") {
    state.permissions = state.permissions.filter((item) => item.id !== data.id)
    renderPermissions()
    loadQuestions()
    return
  }
  if (type === "form.created") {
    const form = data.form
    if (form?.sessionID) {
      state.questions.add(form.sessionID)
      renderSessions()
      updateStatus()
      if (form.sessionID === state.currentId) loadForms(form.sessionID)
    }
    return
  }
  if (type === "form.replied" || type === "form.cancelled") {
    if (data.sessionID === state.currentId) loadForms(data.sessionID)
    loadQuestions()
    return
  }
  if (type.startsWith("session.")) {
    if (
      type === "session.created" ||
      type === "session.renamed" ||
      type === "session.deleted" ||
      type === "session.model.selected" ||
      type === "session.agent.selected"
    ) {
      if (type === "session.deleted" && sessionID) {
        state.tabs = state.tabs.filter((id) => id !== sessionID)
        state.closedTabs = state.closedTabs.filter((id) => id !== sessionID)
        state.pins.delete(sessionID)
        state.unread.delete(sessionID)
        persistTabs()
        persistPins()
        updateDocumentTitle()
      }
      scheduleSessions()
    }
    if (type === "session.execution.started") setBusy(true, sessionID)
    if (
      type === "session.execution.succeeded" ||
      type === "session.execution.failed" ||
      type === "session.execution.interrupted" ||
      type === "session.idle"
    ) {
      setBusy(false, sessionID)
      if (sessionID === state.currentId) clearUnread(sessionID)
      else markUnread(sessionID)
      if (type === "session.execution.succeeded" || type === "session.execution.failed") {
        loadLimits()
        refreshSession(sessionID)
      }
      if (sessionID === state.currentId) scheduleReload(120)
    }
    if (
      type === "session.revert.staged" ||
      type === "session.revert.cleared" ||
      type === "session.revert.committed"
    ) {
      refreshSession(sessionID)
      if (sessionID === state.currentId) {
        renderUndo()
        scheduleReload(120)
      }
      return
    }
    if (
      type === "session.inbox.enqueued" ||
      type === "session.inbox.delivered" ||
      type === "session.inbox.cancelled" ||
      type === "session.inbox.delivery.changed"
    ) {
      if (sessionID === state.currentId) loadQueue(sessionID)
      if (type === "session.inbox.delivered") scheduleReload(160)
      return
    }
    if (sessionID !== state.currentId) return
    if (type === "session.message.content.updated") {
      applyContent(data.messageID, data.content)
      return
    }
    if (type.startsWith("session.tool.") || type.startsWith("session.step.")) {
      if (data.assistantMessageID) scheduleMessage(data.assistantMessageID)
      if (type !== "session.tool.progress") setBusy(true, sessionID)
      return
    }
    if (type.startsWith("session.text.") || type.startsWith("session.reasoning.")) {
      if (data.assistantMessageID) scheduleMessage(data.assistantMessageID)
      if (type.endsWith(".started") || type.endsWith(".delta")) setBusy(true, sessionID)
    }
  }
}

function connect() {
  const source = new EventSource("/api/event")
  source.onopen = () => setConnected(true)
  source.onerror = () => setConnected(false)
  source.onmessage = (event) => {
    let data
    try {
      data = JSON.parse(event.data)
    } catch {
      return
    }
    handleEvent(data)
  }
}

/* ------------------------------- permissions ------------------------------- */

function syncCurrentQuestion() {
  if (!state.currentId) return
  if (state.permissions.length || state.forms.length) state.questions.add(state.currentId)
  else state.questions.delete(state.currentId)
  renderSessions()
  updateStatus()
}

function renderPermissions() {
  const wrap = $("#perm-wrap")
  const permission = state.permissions[0]
  if (!permission) {
    wrap.hidden = true
    syncCurrentQuestion()
    return
  }
  wrap.hidden = false
  $("#perm-action").textContent = permission.action || "unknown action"
  $("#perm-resources").textContent = (permission.resources || []).join("\n")
  $("#perm-message").textContent = permission.message || ""
  $("#perm-queue").textContent =
    state.permissions.length > 1 ? `${state.permissions.length - 1} more waiting` : ""
  syncCurrentQuestion()
}

async function replyPermission(decision) {
  const permission = state.permissions[0]
  if (!permission) return
  try {
    await api(`/api/session/${permission.sessionID}/permission/${permission.id}/reply`, {
      method: "POST",
      body: JSON.stringify({ decision }),
    })
    state.permissions = state.permissions.filter((item) => item.id !== permission.id)
    renderPermissions()
  } catch (error) {
    toast(error.message, "error")
  }
}

/* ----------------------------------- forms ---------------------------------- */

function currentForm() {
  return state.forms[0] || null
}

function renderFormField(field) {
  if (field.hidden) return ""
  const label = `<div class="form-label">${esc(field.title || field.key)}${
    field.required ? ` <span class="req">*</span>` : ""
  }</div>`
  const desc = field.description ? `<div class="form-desc">${esc(field.description)}</div>` : ""
  const value = state.formAnswers[field.key]
  if (field.type === "string" && field.options?.length) {
    const customText = state.formCustom[field.key] || ""
    const isCustom =
      value === "__custom__" ||
      (field.custom && value !== "" && value !== undefined && !field.options.some((option) => option.value === value))
    const options = field.options
      .map(
        (option) => `<label class="form-option">
          <input type="radio" name="f-${esc(field.key)}" value="${esc(option.value)}" data-key="${esc(field.key)}" ${
            value === option.value ? "checked" : ""
          } />
          <span><span class="opt-label">${esc(option.label)}</span>${
            option.description ? `<span class="opt-desc">${esc(option.description)}</span>` : ""
          }</span>
        </label>`,
      )
      .join("")
    const custom = field.custom
      ? `<label class="form-option">
          <input type="radio" name="f-${esc(field.key)}" value="__custom__" data-key="${esc(field.key)}" ${
            isCustom ? "checked" : ""
          } />
          <span class="opt-label">Other</span>
        </label>
        <input class="form-field-text" data-custom="${esc(field.key)}" placeholder="Type a value" value="${esc(
          customText || (isCustom ? value : ""),
        )}" />`
      : ""
    return `<div class="form-field">${label}${desc}${options}${custom}</div>`
  }
  if (field.type === "string") {
    return `<div class="form-field">${label}${desc}<input class="form-field-text" data-key="${esc(field.key)}" value="${esc(
      value || "",
    )}" placeholder="${esc(field.placeholder || "")}" /></div>`
  }
  if (field.type === "boolean") {
    return `<div class="form-field">${label}${desc}<label class="form-option"><input type="checkbox" data-key="${esc(
      field.key,
    )}" ${value ? "checked" : ""} /> <span class="opt-label">yes</span></label></div>`
  }
  if (field.type === "number" || field.type === "integer") {
    return `<div class="form-field">${label}${desc}<input class="form-field-text" type="number" step="${
      field.type === "integer" ? "1" : "any"
    }" data-key="${esc(field.key)}" value="${value ?? ""}" /></div>`
  }
  if (field.type === "multiselect") {
    const selected = Array.isArray(value) ? value : []
    const options = (field.options || [])
      .map(
        (option) => `<label class="form-option">
          <input type="checkbox" data-multi="${esc(field.key)}" value="${esc(option.value)}" ${
            selected.includes(option.value) ? "checked" : ""
          } />
          <span><span class="opt-label">${esc(option.label)}</span>${
            option.description ? `<span class="opt-desc">${esc(option.description)}</span>` : ""
          }</span>
        </label>`,
      )
      .join("")
    return `<div class="form-field">${label}${desc}${options}</div>`
  }
  if (field.type === "external") {
    return `<div class="form-field">${label}${desc}<a class="form-link" href="${esc(
      field.url,
    )}" target="_blank" rel="noreferrer">open</a></div>`
  }
  return ""
}

function renderForm() {
  const wrap = $("#form-wrap")
  const form = currentForm()
  if (!form) {
    wrap.hidden = true
    syncCurrentQuestion()
    return
  }
  if (state.formKey !== form.id) {
    state.formKey = form.id
    state.formAnswers = {}
    state.formCustom = {}
    for (const field of form.fields || []) {
      if (field.default !== undefined) state.formAnswers[field.key] = field.default
      else if (field.type === "boolean") state.formAnswers[field.key] = false
      else if (field.type === "multiselect") state.formAnswers[field.key] = []
      else state.formAnswers[field.key] = ""
    }
  }
  wrap.hidden = false
  $("#form-title").textContent = form.title || "question"
  $("#form-fields").innerHTML = (form.fields || []).map(renderFormField).join("")
  $("#form-queue").textContent = state.forms.length > 1 ? `${state.forms.length - 1} more waiting` : ""
  syncCurrentQuestion()
}

async function submitForm() {
  const form = currentForm()
  if (!form) return
  const answer = {}
  for (const field of form.fields || []) {
    if (field.hidden || field.type === "external") continue
    let value = state.formAnswers[field.key]
    if (field.type === "string" && field.custom && value === "__custom__") {
      value = state.formCustom[field.key] || ""
    }
    const empty =
      value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0)
    if (field.required && empty) {
      toast(`Answer "${field.title || field.key}"`, "error")
      return
    }
    if (empty) continue
    if (field.type === "number" || field.type === "integer") value = Number(value)
    answer[field.key] = value
  }
  try {
    await api(`/api/session/${form.sessionID}/form/${form.id}/reply`, {
      method: "POST",
      body: JSON.stringify({ answer }),
    })
    state.forms = state.forms.filter((item) => item.id !== form.id)
    state.formKey = null
    renderForm()
    toast("Answer sent")
    scheduleReload(120)
    loadQuestions()
  } catch (error) {
    toast(error.message, "error")
  }
}

async function cancelForm() {
  const form = currentForm()
  if (!form) return
  try {
    await api(`/api/session/${form.sessionID}/form/${form.id}`, { method: "DELETE" })
    state.forms = state.forms.filter((item) => item.id !== form.id)
    state.formKey = null
    renderForm()
    loadQuestions()
  } catch (error) {
    toast(error.message, "error")
  }
}

