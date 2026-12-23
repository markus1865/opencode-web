/* --------------------------------- composer -------------------------------- */

const FILE_LIMIT = config.maxAttachmentBytes
const AWAY_PROMPT_INSTRUCTIONS = {
  safe: "Work independently. Make conservative, reversible choices within the requested scope. Do not ask routine follow-up questions; state assumptions in your final summary. Do not perform destructive or external actions, expose secrets, or change scope. If safe progress requires one of those actions or a decision with significant impact, stop and ask.",
  risky: "Work independently and prioritize completing the requested task. Make reasonable assumptions and take broader reversible actions within the requested scope; state assumptions in your final summary. You may change project files and run relevant local checks. Do not perform destructive or external actions, expose secrets, change scope, or bypass OpenCode permissions. If a necessary action needs permission or a formal answer, stop and wait.",
}

function promptWithAwayMode(text) {
  let prompt = String(text ?? "")
  for (const [mode, instruction] of Object.entries(AWAY_PROMPT_INSTRUCTIONS)) {
    const suffix = `\n\n[OpenCode Web ${mode} away mode]\n${instruction}`
    if (prompt.endsWith(suffix)) {
      prompt = prompt.slice(0, -suffix.length)
      break
    }
  }
  const instruction = AWAY_PROMPT_INSTRUCTIONS[state.awayMode]
  if (!instruction || !prompt.trim()) return prompt
  return `${prompt}\n\n[OpenCode Web ${state.awayMode} away mode]\n${instruction}`
}

function autoGrow() {
  const input = $("#input")
  input.style.height = "auto"
  input.style.height = `${Math.min(input.scrollHeight, 240)}px`
  const empty = !input.value.trim() && state.attachments.length === 0
  $("#send").disabled = empty
  $("#queue-send").disabled = empty
}

function renderAttachments() {
  const files = state.attachments
    .map((file, index) => {
      if (String(file.mime || "").startsWith("image/")) {
        return `<div class="attachment"><img src="${file.uri}" alt="${esc(
          file.name,
        )}" /><button data-drop="${index}" title="Remove">×</button></div>`
      }
      const name = esc(file.name)
      return `<div class="attachment file"><span class="attachment-name" title="${name}">${name}</span><button data-drop="${index}" title="Remove">×</button></div>`
    })
    .join("")
  const skills = state.skillMentions
    .map(
      (skill, index) =>
        `<div class="skill-chip"><span>skill: ${esc(
          skill.name,
        )}</span><button data-remove-skill="${index}" title="Remove">×</button></div>`,
    )
    .join("")
  $("#attachments").innerHTML = files + skills
}

function addFiles(files) {
  for (const file of files) {
    if (file.size > FILE_LIMIT) {
      toast(`${file.name}: file is larger than 20 MB`, "error")
      continue
    }
    const reader = new FileReader()
    reader.onload = () => {
      state.attachments.push({
        uri: reader.result,
        name: file.name,
        mime: file.type || "application/octet-stream",
      })
      renderAttachments()
      autoGrow()
    }
    reader.readAsDataURL(file)
  }
}

async function loadLastUser(sessionID = state.currentId) {
  if (!sessionID) {
    state.lastUser = null
    renderUndo()
    return
  }
  try {
    const body = await api(`/api/session/${sessionID}/message?type=user&order=desc&limit=1`)
    if (state.currentId !== sessionID) return
    state.lastUser = body.data?.[0] || null
  } catch {
    /* keep the value from the loaded messages */
  }
  renderUndo()
}

async function loadQueue(sessionID = state.currentId) {
  if (!sessionID) {
    state.queueItems = []
    renderQueue()
    return
  }
  try {
    const body = await api(`/api/session/${sessionID}/inbox`)
    if (state.currentId !== sessionID) return
    state.queueItems = body.data || []
  } catch {
    if (state.currentId === sessionID) state.queueItems = []
  }
  renderQueue()
}

function queueText(item) {
  return item?.payload?.text || item?.type || "item"
}

function renderQueue() {
  const el = $("#queue")
  const items = state.queueItems || []
  if (!items.length) {
    el.hidden = true
    el.innerHTML = ""
    return
  }
  el.hidden = false
  el.innerHTML =
    `<div class="queue-head">queued · ${items.length}</div>` +
    items
      .map((item) => {
        const text = queueText(item)
        const delivery = item.delivery || "queue"
        const next = delivery === "queue" ? "steer" : "queue"
        return `<div class="queue-item" data-inbox="${esc(item.id)}">
          <span class="queue-kind">${esc(delivery)}</span>
          <span class="queue-text" title="${esc(text)}">${esc(text)}</span>
          ${
            item.type === "user"
              ? `<button class="queue-action" data-queue-edit="${esc(item.id)}">edit</button>`
              : ""
          }
          <button class="queue-action" data-queue-delivery="${esc(item.id)}" title="Make this ${next}">→${next}</button>
          <button class="queue-action danger" data-queue-cancel="${esc(item.id)}" title="Cancel">×</button>
        </div>`
      })
      .join("")
}

async function cancelQueueItem(inboxID, restore = false) {
  const sessionID = state.currentId
  if (!sessionID) return
  const item = state.queueItems.find((entry) => entry.id === inboxID)
  try {
    await api(`/api/session/${sessionID}/inbox/${inboxID}`, { method: "DELETE" })
    state.queueItems = state.queueItems.filter((entry) => entry.id !== inboxID)
    renderQueue()
    if (restore && item) {
      const input = $("#input")
      input.value = queueText(item)
      autoGrow()
      input.focus()
      toast("Moved to the prompt")
    }
  } catch (error) {
    toast(error.message, "error")
  }
}

async function changeQueueDelivery(inboxID) {
  const sessionID = state.currentId
  if (!sessionID) return
  const item = state.queueItems.find((entry) => entry.id === inboxID)
  if (!item) return
  const delivery = item.delivery === "queue" ? "steer" : "queue"
  try {
    await api(`/api/session/${sessionID}/inbox/${inboxID}`, {
      method: "PATCH",
      body: JSON.stringify({ delivery }),
    })
    item.delivery = delivery
    renderQueue()
  } catch (error) {
    toast(error.message, "error")
  }
}

async function restoreSessionAgent(session, directory) {
  if (!session?.id || !directory) return
  const previous = [...state.sessions, ...(state.archivedSessions || [])]
    .filter((item) => item.id !== session.id && item.agent && item.location?.directory === directory)
    .sort(
      (left, right) =>
        (right.time?.busy || right.time?.created || 0) -
        (left.time?.busy || left.time?.created || 0),
    )[0]
  if (!previous?.agent) return

  try {
    const params = new URLSearchParams()
    params.set("location[directory]", directory)
    const body = await api(`/api/agent?${params}`)
    const agents = body.data || body
    if (
      !Array.isArray(agents) ||
      !agents.some(
        (agent) =>
          agent?.id === previous.agent &&
          !agent.hidden &&
          (!agent.mode || agent.mode === "primary" || agent.mode === "all"),
      )
    ) {
      return
    }
    await api(`/api/session/${session.id}/agent`, {
      method: "POST",
      body: JSON.stringify({ agent: previous.agent }),
    })
    session.agent = previous.agent
  } catch {
    /* agent restoration is optional; keep the new session usable */
  }
}

async function createSession(directoryOverride = null) {
  if (state.query) clearSearch()
  const current = state.sessions.find((item) => item.id === state.currentId)
  const directory = directoryOverride || current?.location?.directory || state.recentDirs[0] || null
  const backend = usableBackend()
  if (!backend) throw new Error("No enabled backend is available")
  const model =
    [current?.model, state.lastModel].find((item) => item && modelBackend(item) === backend) || null
  const create = async (withLocation) => {
    const body = {}
    if (withLocation && directory) body.location = { directory }
    if (model) body.model = model
    if (backend === "copilot") body.backend = "copilot"
    return api("/api/session", { method: "POST", body: JSON.stringify(body) })
  }
  let response
  try {
    response = await create(true)
  } catch (error) {
    if (!directory) throw error
    toast(`Directory ${directory} is not available. Using the default directory.`, "error")
    response = await create(false)
  }
  const session = response.data || response
  if (!session?.id) throw new Error("session was not created")
  await restoreSessionAgent(session, session.location?.directory || directory)
  if (session.location?.directory) rememberDir(session.location.directory)
  if (model) rememberModel(model)
  await loadSessions(false)
  if (session.agent) {
    const loaded = state.sessions.find((item) => item.id === session.id)
    if (loaded) loaded.agent = session.agent
  }
  await selectSession(session.id)
  if (state.currentId === session.id) focusPrompt()
  return session.id
}

async function send(delivery = "steer") {
  const input = $("#input")
  const text = input.value.trim()
  const mentioned = collectMentions(text)
  const skillMentions = collectSkillMentions(text)
  if (!text && state.attachments.length === 0 && mentioned.length === 0) return
  $("#send").disabled = true
  const queued = delivery === "queue" && state.busy
  try {
    if (!state.currentId) await createSession()
    if (state.revert) await commitRevert()
    const payload = { text: promptWithAwayMode(text) }
    if (delivery === "queue") payload.delivery = "queue"
    const files = [
      ...state.attachments.map((file) => ({ uri: file.uri, name: file.name })),
      ...mentioned,
    ]
    if (files.length) payload.files = files
    if (skillMentions.length) payload.skills = skillMentions
    await api(`/api/session/${state.currentId}/prompt`, {
      method: "POST",
      body: JSON.stringify(payload),
    })
    const session = state.sessions.find((item) => item.id === state.currentId)
    if (session?.location?.directory) rememberDir(session.location.directory)
    const model = currentModel()
    if (model) rememberModel(model)
    rememberPrompt(text)
    input.value = ""
    state.attachments = []
    state.mentions = []
    state.skillMentions = []
    closePromptMenu()
    renderAttachments()
    autoGrow()
    setBusy(true)
    if (queued) {
      const queuedSession = state.currentId
      toast("Queued")
      setTimeout(() => loadQueue(queuedSession), 250)
    }
    loadLastUser()
    scheduleReload(200)
  } catch (error) {
    toast(error.message, "error")
  } finally {
    autoGrow()
  }
}

