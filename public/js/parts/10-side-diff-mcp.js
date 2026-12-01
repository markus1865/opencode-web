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
  closeAgentMenu()
  $("#diff-wrap").hidden = false
  $("#diff-summary").textContent = ""
  const list = $("#diff-list")
  list.innerHTML = `<div class="keys-empty">loading…</div>`
  try {
    const [first, last, base] = await Promise.all([
      api(`/api/session/${sessionID}/message?type=user&order=asc&limit=1`),
      api(`/api/session/${sessionID}/message?type=user&order=desc&limit=1`),
      vcsBaseLabel(),
    ])
    const from = first.data?.[0]?.id
    const to = last.data?.[0]?.id
    if (!from) {
      list.innerHTML = `<div class="keys-empty">no changes</div>`
      return
    }
    const params = new URLSearchParams({ from, context: "3" })
    if (to && to !== from) params.set("to", to)
    const body = await api(`/api/session/${sessionID}/diff?${params}`)
    if (state.currentId !== sessionID || $("#diff-wrap").hidden) return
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
    list.innerHTML = `<div class="keys-empty">${esc(error.message)}</div>`
  }
}

function closeDiff() {
  $("#diff-wrap").hidden = true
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

