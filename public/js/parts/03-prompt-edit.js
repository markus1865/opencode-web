/* ------------------------------ prompt editing ----------------------------- */

function focusEditText() {
  const textarea = document.querySelector("[data-edit-text]")
  if (!textarea) return
  textarea.focus()
  textarea.setSelectionRange(textarea.value.length, textarea.value.length)
}

function updateEditRun() {
  const button = document.querySelector("[data-edit-run]")
  if (!button || !state.edit) return
  const reason =
    runBlockedReason(state.edit.text, state.busy, Boolean(state.edit.files?.length)) ||
    (state.editRunning ? "The prompt is sending. Wait." : "")
  button.disabled = Boolean(reason)
  button.title = reason || "Reset the history to this point and run the prompt"
}

function openEdit(messageID) {
  if (state.editRunning) return
  const message = messageById(messageID)
  if (!message || message.type !== "user") return
  const previous = messageById(state.edit?.messageID)
  state.edit = {
    messageID,
    text: message.text || "",
    files: message.files || [],
    agents: message.agents || [],
    skills: message.skills || [],
  }
  if (previous && previous.id !== messageID) renderMessageNode(previous)
  renderMessageNode(message)
  focusEditText()
}

function cancelEdit() {
  const draft = state.edit
  if (!draft) return
  state.edit = null
  const message = messageById(draft.messageID)
  if (message) {
    renderMessageNode(message)
    document.querySelector(`[data-edit="${CSS.escape(draft.messageID)}"]`)?.focus()
    return
  }
  renderTimeline()
}

async function revertTo(sessionID, messageID) {
  await api(`/api/session/${sessionID}/revert/stage`, {
    method: "POST",
    body: JSON.stringify({ messageID, files: false }),
  })
  try {
    await api(`/api/session/${sessionID}/revert/commit`, { method: "POST" })
  } catch (error) {
    await api(`/api/session/${sessionID}/revert`, { method: "DELETE" }).catch(() => {})
    throw error
  }
}

async function runEdit() {
  const draft = state.edit
  const sessionID = state.currentId
  if (!draft || !sessionID || state.editRunning) return
  if (runBlockedReason(draft.text, state.busy, Boolean(draft.files?.length))) return
  state.editRunning = true
  updateEditRun()
  if (messageById(draft.messageID)) {
    try {
      await revertTo(sessionID, draft.messageID)
    } catch (error) {
      state.editRunning = false
      updateEditRun()
      toast(`Cannot reset the history: ${error.message}`, "error")
      return
    }
  }
  await loadMessages(sessionID)
  try {
    await api(`/api/session/${sessionID}/prompt`, {
      method: "POST",
      body: JSON.stringify(promptPayload(draft, promptWithAwayMode(draft.text), state.skills)),
    })
  } catch (error) {
    state.editRunning = false
    loadActive().then(updateEditRun)
    toast(`The history is reset, but the prompt did not send. ${error.message}`, "error")
    return
  }
  setBusy(true, sessionID)
  rememberPrompt(draft.text)
  loadLastUser(sessionID)
  state.edit = null
  state.editRunning = false
  state.revert = null
  state.undoText = ""
  renderUndo()
  renderTimeline(true)
  scrollBottom()
  scheduleReload(200)
}

/* --------------------------------- undo, redo ------------------------------- */

function renderUndo() {
  const bar = $("#undo-bar")
  const button = $("#undo-btn")
  if (!bar || !button) return
  bar.hidden = !state.revert
  button.hidden =
    !state.currentId ||
    state.currentId.startsWith("cop_") ||
    state.busy ||
    !state.lastUser ||
    Boolean(state.revert)
}

async function stageUndo() {
  const sessionID = state.currentId
  if (!sessionID) return
  closePromptMenu()
  if (state.busy) {
    toast("Wait for the run to finish.", "error")
    return
  }
  if (state.revert) {
    toast("A revert is already staged. Press redo to cancel it.", "error")
    return
  }
  let message = state.lastUser
  if (!message) {
    try {
      const body = await api(`/api/session/${sessionID}/message?type=user&order=desc&limit=1`)
      message = body.data?.[0] || null
    } catch {
      message = null
    }
  }
  if (!message) {
    toast("No prompt to undo.", "error")
    return
  }
  try {
    await api(`/api/session/${sessionID}/revert/stage`, {
      method: "POST",
      body: JSON.stringify({ messageID: message.id, files: true }),
    })
    state.undoText = message.text || ""
    state.revert = { messageID: message.id }
    await refreshSession(sessionID)
    if (!state.revert) state.revert = { messageID: message.id }
    if (state.currentId !== sessionID) return
    await loadMessages(sessionID)
    const input = $("#input")
    input.value = message.text || ""
    state.mentions = (message.files || [])
      .filter((file) => String(file.mention?.text || "").startsWith("@"))
      .map((file) => {
        const mentioned = String(file.mention.text).slice(1)
        const quoted = mentioned.match(/^"([^"]*)"/)
        const path = quoted ? quoted[1] : mentioned.split("#")[0]
        const sourceUri = file.source?.type === "uri" ? file.source.uri : null
        const uri = String(sourceUri || file.uri || "").split("?")[0]
        const name = String(file.name || path).split("#")[0]
        return { path, uri, name }
      })
      .filter((mention) => mention.path && mention.uri)
    state.skillMentions = (message.skills || [])
      .filter((skill) => skill?.id)
      .map((skill) => ({ id: skill.id, name: skill.name || skill.id }))
    renderAttachments()
    autoGrow()
    input.focus()
    renderUndo()
    toast("Undo staged. Edit the prompt, or press redo.")
  } catch (error) {
    toast(error.message, "error")
  }
}

async function redoRevert() {
  const sessionID = state.currentId
  if (!sessionID || !state.revert) {
    toast("No redo to run.")
    return
  }
  try {
    await api(`/api/session/${sessionID}/revert`, { method: "DELETE" })
    const text = state.undoText
    state.revert = null
    state.undoText = ""
    if (text && $("#input").value === text) {
      $("#input").value = ""
      state.mentions = []
      state.skillMentions = []
      renderAttachments()
      autoGrow()
    }
    await refreshSession(sessionID)
    if (state.currentId !== sessionID) return
    await loadMessages(sessionID)
    loadLastUser(sessionID)
    renderUndo()
    toast("History restored.")
  } catch (error) {
    toast(error.message, "error")
  }
}

async function commitRevert() {
  const sessionID = state.currentId
  if (!sessionID || !state.revert) return
  await api(`/api/session/${sessionID}/revert/commit`, { method: "POST" })
  state.revert = null
  state.undoText = ""
  await refreshSession(sessionID)
  renderUndo()
}

