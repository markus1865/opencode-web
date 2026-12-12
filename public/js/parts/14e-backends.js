/* -------------------------------- backends --------------------------------- */

const BACKEND_LABELS = { opencode: "OpenCode", copilot: "Copilot CLI" }
const BACKEND_NOTES = {
  opencode: "models, agents, MCP, worktrees, diff",
  copilot: "models, permissions, tools · fewer features",
}

async function loadBackends() {
  try {
    const body = await api("/web/backends")
    state.opencode = { available: body.opencode?.available !== false }
    state.copilot = {
      available: Boolean(body.copilot?.available),
      connected: Boolean(body.copilot?.connected),
      permissionMode: COPILOT_PERMISSION_MODES.includes(body.copilot?.permissionMode) ? body.copilot.permissionMode : "ask",
    }
  } catch {
    state.opencode = { available: true }
    state.copilot = { available: false, connected: false, permissionMode: "ask" }
  }
  renderCopilotPermission()
  if (state.currentId) {
    const current = sessionBackend(state.currentId)
    if (backendAvailable(current)) state.backend = current
  }
  renderBackend()
  renderSessions()
  updateHeader()
}

function renderBackend() {
  const choice = backendChoice()
  if (!choice) closeBackendMenu()
  $("#backend-label").hidden = !choice
  $("#backend-switch").hidden = !choice
  for (const button of $("#backend-switch").querySelectorAll("[data-backend]")) {
    const selected = button.dataset.backend === state.backend
    button.classList.toggle("on", selected)
    button.setAttribute("aria-pressed", String(selected))
  }
  $("#new-session").textContent = choice ? `+ new session (${BACKEND_LABELS[state.backend]})` : "+ new session"
  const pill = $("#backend-pill")
  pill.hidden = !choice
  pill.textContent = `${state.backend === "copilot" ? "⬡" : "◍"} ${BACKEND_LABELS[state.backend]} ▾`
  pill.classList.toggle("copilot", state.backend === "copilot")
  pill.title = "Backend for new sessions"
  const conn = $("#conn-copilot")
  conn.hidden = !backendAvailable("copilot")
  conn.classList.toggle("on", state.copilot.connected)
  conn.title = state.copilot.connected ? "Copilot CLI is connected" : "Copilot CLI starts on first use"
}

function renderBackendMenu() {
  $("#backend-menu").innerHTML = Object.keys(BACKEND_LABELS)
    .map(
      (id) => `<button class="effort-item backend-item ${id === state.backend ? "current" : ""}" data-backend="${id}">
        <span class="effort-check">${id === state.backend ? "✓" : ""}</span>
        <span>${esc(BACKEND_LABELS[id])}<small>${esc(BACKEND_NOTES[id])}</small></span>
      </button>`,
    )
    .join("")
}

function closeBackendMenu() {
  const menu = $("#backend-menu")
  if (menu.contains(document.activeElement)) $("#backend-pill").focus()
  menu.hidden = true
  $("#backend-pill").setAttribute("aria-expanded", "false")
}

function toggleBackendMenu() {
  const menu = $("#backend-menu")
  if (!menu.hidden) {
    closeBackendMenu()
    return
  }
  closeModelMenu()
  closeEffortMenu()
  closeAgentMenu()
  closeAwayModeMenu()
  closeCopilotPermissionMenu()
  renderBackendMenu()
  menu.hidden = false
  $("#backend-pill").setAttribute("aria-expanded", "true")
  menu.querySelector(".current")?.focus()
}

function setBackend(backend) {
  if (!BACKEND_LABELS[backend] || !backendAvailable(backend)) return
  state.backend = backend
  localStorage.setItem("ocweb.backend", backend)
  closeBackendMenu()
  renderBackend()
  toast(`New sessions use ${BACKEND_LABELS[backend]}`)
}

$("#backend-switch").addEventListener("click", (event) => {
  const button = event.target.closest("[data-backend]")
  if (button) setBackend(button.dataset.backend)
})
$("#backend-pill").addEventListener("click", (event) => {
  event.stopPropagation()
  toggleBackendMenu()
})
$("#backend-menu").addEventListener("click", (event) => {
  const item = event.target.closest("[data-backend]")
  if (item) setBackend(item.dataset.backend)
})
$("#backend-menu").addEventListener("keydown", (event) =>
  handleMenuKeys(event, () => {
    closeBackendMenu()
    $("#backend-pill").focus()
  }),
)
document.addEventListener("click", (event) => {
  if (!event.target.closest(".backend-wrap")) closeBackendMenu()
})
// The other pills stop their click from reaching the document, so they close this menu here.
for (const selector of ["#model-pill", "#effort-pill", "#agent-pill", "#away-mode-pill", "#allow-pill"]) {
  $(selector).addEventListener("click", () => closeBackendMenu())
}
