/* ------------------------------- side question ------------------------------ */

function closeBtw() {
  $("#btw-wrap").hidden = true
}

async function askSideQuestion(question) {
  const sessionID = state.currentId
  const prompt = String(question ?? "").trim()
  if (!sessionID) {
    toast("Select a session first.", "error")
    return
  }
  if (!prompt) {
    toast("Type a question after /btw.", "error")
    return
  }
  state.btwText = ""
  $("#btw-question").textContent = prompt
  $("#btw-body").innerHTML = `<div class="keys-empty">thinking…</div>`
  $("#btw-copy").disabled = true
  $("#btw-wrap").hidden = false
  try {
    const body = await api(`/api/session/${sessionID}/generate`, {
      method: "POST",
      body: JSON.stringify({ prompt }),
    })
    const data = body.data || body
    state.btwText = data.text || ""
    $("#btw-body").innerHTML = `<div class="md">${markdown(state.btwText)}</div>`
    $("#btw-copy").disabled = !state.btwText
    const usage = []
    if (data.tokens) usage.push(`${fmtNum((data.tokens.input || 0) + (data.tokens.output || 0))} tok`)
    if (data.cost) usage.push(`$${Number(data.cost).toFixed(data.cost < 1 ? 3 : 2)}`)
    if (usage.length) {
      $("#btw-body").insertAdjacentHTML("beforeend", `<div class="btw-meta">${esc(usage.join(" · "))}</div>`)
    }
    refreshSession(sessionID)
    loadLimits()
  } catch (error) {
    $("#btw-body").innerHTML = `<div class="keys-empty">${esc(error.message)}</div>`
  }
}

/* ----------------------------------- diff ---------------------------------- */

let diffRequest = 0

function diffIsCurrent(request, sessionID) {
  return request === diffRequest && state.currentId === sessionID && !$("#diff-wrap").hidden
}

function patchHtml(patch) {
  return patch
    .split("\n")
    .filter((line) => !/^(diff --git|index |--- |\+\+\+ |===)/.test(line))
    .map((line) => {
      const kind = line.startsWith("@@")
        ? "hunk"
        : line.startsWith("+")
          ? "add"
          : line.startsWith("-")
            ? "del"
            : ""
      return `<div class="diff-line ${kind}">${esc(line) || " "}</div>`
    })
    .join("")
}

async function openDiff() {
  const sessionID = state.currentId
  if (!sessionID) return
  const request = ++diffRequest
  closeAgentMenu()
  $("#diff-wrap").hidden = false
  $("#diff-title").textContent = "changes"
  $("#diff-summary").textContent = ""
  const list = $("#diff-list")
  list.innerHTML = `<div class="keys-empty">loading…</div>`
  try {
    const [first, last, base] = await Promise.all([
      api(`/api/session/${sessionID}/message?type=user&order=asc&limit=1`),
      api(`/api/session/${sessionID}/message?type=user&order=desc&limit=1`),
      vcsBaseLabel(),
    ])
    if (!diffIsCurrent(request, sessionID)) return
    const from = first.data?.[0]?.id
    const to = last.data?.[0]?.id
    if (!from) {
      list.innerHTML = `<div class="keys-empty">no changes</div>`
      return
    }
    const params = new URLSearchParams({ from, context: "3" })
    if (to && to !== from) params.set("to", to)
    const body = await api(`/api/session/${sessionID}/diff?${params}`)
    if (!diffIsCurrent(request, sessionID)) return
    const files = body.data || []
    if (!files.length) {
      list.innerHTML = `<div class="keys-empty">no changes</div>`
      return
    }
    const adds = files.reduce((sum, file) => sum + (file.additions || 0), 0)
    const dels = files.reduce((sum, file) => sum + (file.deletions || 0), 0)
    $("#diff-summary").textContent = `${files.length} file${files.length === 1 ? "" : "s"} · +${adds} −${dels}${
      base ? ` · ${base}` : ""
    }`
    list.innerHTML = files
      .map(
        (file) => `<details class="diff-file" ${files.length <= 3 ? "open" : ""}>
          <summary>
            <span class="diff-status ${esc(file.status)}">${esc(file.status[0].toUpperCase())}</span>
            <span class="diff-name">${esc(file.file)}</span>
            <span class="diff-count"><span class="add">+${file.additions}</span> <span class="del">−${file.deletions}</span></span>
          </summary>
          <div class="diff-patch">${patchHtml(file.patch || "")}${
            file.more ? `<div class="diff-line hunk">… patch truncated</div>` : ""
          }</div>
        </details>`,
      )
      .join("")
  } catch (error) {
    if (diffIsCurrent(request, sessionID)) list.innerHTML = `<div class="keys-empty">${esc(error.message)}</div>`
  }
}

function closeDiff() {
  diffRequest += 1
  $("#diff-wrap").hidden = true
}

// Resolve paths lexically: this view reads the transcript, not the filesystem.
function relatedPath(file, directory) {
  if (typeof file !== "string" || !file) return null
  if (!file.startsWith("/") && (typeof directory !== "string" || !directory.startsWith("/"))) return null
  const parts = []
  const path = file.startsWith("/") ? file : `${directory}/${file}`
  for (const part of path.split("/")) {
    if (!part || part === ".") continue
    if (part === "..") parts.pop()
    else parts.push(part)
  }
  return `/${parts.join("/")}`
}

async function relatedPages(url, isCurrent) {
  const items = []
  const cursors = new Set()
  let next = url
  while (next && isCurrent()) {
    const body = await api(next)
    if (!isCurrent()) return null
    if (!Array.isArray(body.data)) throw new Error("Invalid response")
    items.push(...body.data)
    const cursor = body.cursor?.next
    if (!cursor) break
    if (cursors.has(cursor)) throw new Error("Pagination did not advance")
    cursors.add(cursor)
    const params = new URLSearchParams(url.split("?")[1] || "")
    params.delete("order")
    params.set("cursor", cursor)
    next = `${url.split("?")[0]}?${params}`
  }
  return isCurrent() ? items : null
}

function relatedEdits(messages, directory, rootDirectory, sessionID) {
  const edits = []
  let incomplete = false
  const chronological = messages.slice().reverse()
  const firstMove = chronological.find((message) => message.type === "location-switched")
  let location = firstMove ? firstMove.previous?.location?.directory : directory
  for (const message of chronological) {
    if (message.type === "location-switched") {
      location = message.location?.directory
      continue
    }
    for (const part of message.content || []) {
      if (part.type !== "tool" || part.state?.status !== "completed") continue
      if (!/(^|\.)(edit|write|patch|apply_patch)$/.test(part.name || "")) continue
      const input = part.state.input || {}
      const files = part.state.metadata?.files
      const records = Array.isArray(files) && files.length ? files : [{ file: input.filePath || input.file_path || input.path }]
      for (const record of records) {
        const file = relatedPath(record.file, location)
        if (!file) {
          if (record.file) incomplete = true
          continue
        }
        if (file === rootDirectory || file.startsWith(rootDirectory === "/" ? "/" : `${rootDirectory}/`)) continue
        edits.push({
          file, sessionID, patch: record.patch, oldText: record.oldText, newText: record.newText,
          truncated: Boolean(record.more || part.state.metadata?.truncated),
        })
      }
    }
  }
  return { edits, incomplete }
}

function relatedEditHtml(edit, sessionID) {
  const source = edit.sessionID === sessionID ? "session" : "subagent"
  let body = `<div class="diff-line hunk">diff not recorded</div>`
  if (typeof edit.patch === "string" && edit.patch) body = patchHtml(edit.patch)
  else if (typeof edit.oldText === "string" || typeof edit.newText === "string") {
    const lines = []
    if (typeof edit.oldText === "string") lines.push(...edit.oldText.split("\n").map((line) => `<div class="diff-line del">−${esc(line)}</div>`))
    if (typeof edit.newText === "string") lines.push(...edit.newText.split("\n").map((line) => `<div class="diff-line add">+${esc(line)}</div>`))
    body = lines.join("")
  }
  const truncated = edit.truncated ? `<div class="diff-line hunk">… patch truncated</div>` : ""
  return `<div class="diff-line hunk">${source} edit</div>${body}${truncated}`
}

async function openRelatedDiff() {
  const sessionID = state.currentId
  if (!sessionID) return
  const request = ++diffRequest
  const isCurrent = () => diffIsCurrent(request, sessionID)
  closeAgentMenu()
  $("#diff-wrap").hidden = false
  $("#diff-title").textContent = "related changes"
  $("#diff-summary").textContent = ""
  const list = $("#diff-list")
  list.innerHTML = `<div class="keys-empty">loading…</div>`
  const root = [...state.sessions, ...(state.archivedSessions || [])].find((item) => item.id === sessionID)
  const rootDirectory = relatedPath(".", root?.location?.directory)
  if (!rootDirectory) {
    list.innerHTML = `<div class="keys-empty">session directory is not available</div>`
    return
  }
  const pending = [root]
  const seen = new Set([sessionID])
  const edits = []
  let incomplete = false
  while (pending.length && isCurrent()) {
    const session = pending.shift()
    const id = encodeURIComponent(session.id)
    try {
      const children = await relatedPages(`/api/session?${new URLSearchParams({ parentID: session.id, limit: "200" })}`, isCurrent)
      if (!children) return
      for (const child of children) {
        if (!child?.id || child.parentID !== session.id || child.fork || seen.has(child.id)) continue
        seen.add(child.id)
        pending.push(child)
      }
    } catch {
      incomplete = true
    }
    try {
      const messages = await relatedPages(`/api/session/${id}/message?limit=200&order=desc`, isCurrent)
      if (!messages) return
      const result = relatedEdits(messages, session.location?.directory, rootDirectory, session.id)
      incomplete ||= result.incomplete
      edits.push(...result.edits)
    } catch {
      incomplete = true
    }
  }
  if (!isCurrent()) return
  const files = new Map()
  for (const edit of edits) {
    if (!files.has(edit.file)) files.set(edit.file, [])
    files.get(edit.file).push(edit)
  }
  $("#diff-summary").textContent = `${files.size} file${files.size === 1 ? "" : "s"}${incomplete ? " · incomplete" : ""}`
  const note = `<div class="keys-empty">Recorded tool edits only; shell edits and unrecorded diffs may be missing.${incomplete ? " Some session records could not be loaded." : ""}</div>`
  if (!files.size) {
    list.innerHTML = `${note}<div class="keys-empty">no recorded outside edits</div>`
    return
  }
  list.innerHTML = note + [...files].map(([file, entries]) => `<details class="diff-file" ${files.size <= 3 ? "open" : ""}>
    <summary><span class="diff-name">${esc(file)}</span><span class="diff-count">${entries.length} edit${entries.length === 1 ? "" : "s"}</span></summary>
    <div class="diff-patch">${entries.map((entry) => relatedEditHtml(entry, sessionID)).join("")}</div>
  </details>`).join("")
}

/* ----------------------------------- mcp ----------------------------------- */

function renderMcp() {
  const button = $("#mcp-btn")
  if (!state.mcp.length) {
    button.hidden = true
    $("#mcp-menu").hidden = true
    return
  }
  const connected = state.mcp.filter((server) => server.status?.status === "connected").length
  const failed = state.mcp.some((server) => ["failed", "needs_auth"].includes(server.status?.status))
  button.textContent = `mcp ${connected}/${state.mcp.length}`
  button.className = `mcp-btn${failed ? " bad" : connected === state.mcp.length ? " ok" : ""}`
  button.hidden = false
  $("#mcp-menu").innerHTML = state.mcp
    .map((server) => {
      const status = server.status?.status || "unknown"
      return `<div class="mcp-row">
        <span class="mcp-dot ${esc(status)}"></span>
        <span class="mcp-name">${esc(server.title || server.name)}</span>
        <span class="mcp-status">${esc(status.replace("_", " "))}</span>
        ${server.status?.error ? `<div class="mcp-error">${esc(server.status.error)}</div>` : ""}
      </div>`
    })
    .join("")
}

function openMcpMenu() {
  if (!state.mcp.length) {
    toast("No MCP servers")
    return
  }
  if (window.innerWidth <= 820) setSidebar(true)
  $("#mcp-menu").hidden = false
}

