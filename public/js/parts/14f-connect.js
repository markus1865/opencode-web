/* --------------------------------- connect ---------------------------------- */

const CONNECT_POLL_MS = 500
const CONNECT_METHOD_TYPES = ["key", "oauth", "external", "command"]

// The panel keeps its own state. The OpenCode server stores every credential
// and attempt, so a closed panel can drop its state safely.
const connectState = {
  open: false,
  view: "list",
  integrations: [],
  loading: false,
  loadToken: 0,
  openToken: 0,
  attemptToken: 0,
  pollTimer: null,
  integrationID: null,
  methodID: null,
  credentialID: null,
  answers: {},
  custom: {},
  customSelected: {},
  key: "",
  code: "",
  label: "",
  attempt: null,
  attemptKind: null,
  oauthToken: null,
  output: "",
  busy: "",
  error: "",
  search: "",
  renderedView: null,
}

let connectReturnFocus = null

function connectDirectory() {
  return currentSession()?.location?.directory || state.recentDirs?.[0] || ""
}

function connectLocation() {
  return locationQuery(connectDirectory())
}

function connectFindIntegration(id = connectState.integrationID) {
  return connectState.integrations.find((item) => item.id === id) || null
}

function connectFindMethod(id = connectState.methodID) {
  return (connectFindIntegration()?.methods || []).find((item) => connectMethodID(item) === id) || null
}

// A key method has no ID in the API. The key flow needs no method ID, so the
// panel uses one stable local name.
function connectMethodID(method) {
  return method.type === "key" ? "key" : method.id
}

function connectAccounts(integration = connectFindIntegration()) {
  return (integration?.connections || []).filter((item) => item.type === "credential")
}

function connectMethods(integration = connectFindIntegration()) {
  return (integration?.methods || []).filter((method) => CONNECT_METHOD_TYPES.includes(method.type))
}

function connectEnvMethods(integration = connectFindIntegration()) {
  return (integration?.methods || []).filter((method) => method.type === "env")
}

function connectMethodLabel(method) {
  if (!method) return "account"
  if (method.type === "key") return method.label || "API key"
  return method.label || method.id || method.type
}

function connectFieldActive(field, answers) {
  if (field.type === "external" || !field.when?.length) return true
  return field.when.every((rule) => {
    const value = answers?.[rule.key]
    if (value === undefined) return false
    const equal = Array.isArray(value) ? value.includes(rule.value) : value === rule.value
    return rule.op === "eq" ? equal : !equal
  })
}

function connectAnswers(fields = []) {
  const answers = {}
  for (const field of fields) {
    if (field.default !== undefined) answers[field.key] = field.default
    else if (field.type === "boolean") answers[field.key] = false
    else if (field.type === "multiselect") answers[field.key] = []
    else answers[field.key] = ""
  }
  return answers
}

function connectFieldError(field, value) {
  const name = field.title || field.key
  if (field.type === "string") {
    if (typeof value !== "string") return `Expected text for ${name}`
    if (field.required && !value) return `Answer "${name}"`
    if (field.minLength !== undefined && value.length < field.minLength) return `${name} is too short`
    if (field.maxLength !== undefined && value.length > field.maxLength) return `${name} is too long`
    if (field.pattern) {
      let pattern
      try {
        pattern = new RegExp(field.pattern)
      } catch {
        return `${name} has an invalid pattern`
      }
      if (!pattern.test(value)) return `${name} does not match the pattern`
    }
    if (field.format === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      return `Expected an email for ${name}`
    }
    if (field.format === "uri" && !URL.canParse(value)) return `Expected a URL for ${name}`
    if (field.format === "date") {
      const date = new Date(`${value}T00:00:00.000Z`)
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        Number.isNaN(date.getTime()) ||
        date.toISOString().slice(0, 10) !== value
      ) return `Expected a date for ${name}`
    }
    if (field.format === "date-time" && Number.isNaN(new Date(value).getTime())) {
      return `Expected a date and time for ${name}`
    }
    if (field.options?.length && !field.custom && !field.options.some((option) => option.value === value)) {
      return `Invalid option for ${name}`
    }
    return ""
  }
  if (field.type === "number" || field.type === "integer") {
    if (typeof value !== "number" || !Number.isFinite(value)) return `Expected a number for ${name}`
    if (field.type === "integer" && !Number.isInteger(value)) return `Expected a whole number for ${name}`
    if (field.minimum !== undefined && value < field.minimum) return `${name} is too small`
    if (field.maximum !== undefined && value > field.maximum) return `${name} is too large`
    return ""
  }
  if (field.type === "boolean") {
    return typeof value === "boolean" ? "" : `Expected yes or no for ${name}`
  }
  if (field.type === "multiselect") {
    if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
      return `Expected a list for ${name}`
    }
    if (field.required && !value.length) return `Answer "${name}"`
    if (field.minItems !== undefined && value.length < field.minItems) return `Too few choices for ${name}`
    if (field.maxItems !== undefined && value.length > field.maxItems) return `Too many choices for ${name}`
    if (field.options?.length && !field.custom && value.some(
      (item) => !field.options.some((option) => option.value === item),
    )) return `Invalid option for ${name}`
    return ""
  }
  return ""
}

function connectCollectAnswer(fields, answers, custom) {
  const result = {}
  for (const field of fields || []) {
    if (!connectFieldActive(field, answers)) continue
    if (field.hidden) {
      if (field.default !== undefined) result[field.key] = field.default
      continue
    }
    let value = answers?.[field.key]
    if (field.type === "string" && field.options?.length && field.custom && value === "__custom__") {
      value = custom?.[field.key] || ""
    }
    if (field.type === "number" || field.type === "integer") {
      value = value === "" || value === undefined || value === null ? undefined : Number(value)
    }
    if (field.type === "external") {
      if (value !== true) throw new Error(`Confirm "${field.title || field.key}"`)
      result[field.key] = true
      continue
    }
    const empty =
      value === undefined ||
      value === null ||
      value === "" ||
      (Array.isArray(value) && value.length === 0)
    if (empty) {
      if (field.required) throw new Error(`Answer "${field.title || field.key}"`)
      continue
    }
    const message = connectFieldError(field, value)
    if (message) throw new Error(message)
    result[field.key] = value
  }
  return result
}

function connectFilteredIntegrations() {
  const query = connectState.search.trim().toLowerCase()
  return connectState.integrations
    .filter(
      (item) =>
        !query ||
        String(item.name || "").toLowerCase().includes(query) ||
        String(item.id || "").toLowerCase().includes(query),
    )
    .slice()
    .sort(
      (left, right) =>
        String(left.name || left.id).localeCompare(String(right.name || right.id)) ||
        String(left.id).localeCompare(String(right.id)),
    )
}

function connectRowMeta(integration) {
  const accounts = connectAccounts(integration)
  const parts = []
  if (accounts.length) parts.push(`${accounts.length} account${accounts.length === 1 ? "" : "s"}`)
  if (accounts.some((account) => account.status)) parts.push("sign in required")
  if (!parts.length) {
    const methods = connectMethods(integration)
    if (methods.length) parts.push(connectMethodLabel(methods[0]))
    else {
      const env = connectEnvMethods(integration)[0]
      if (env?.names?.length) parts.push(`env ${env.names.join(", ")}`)
    }
  }
  return parts.join(" · ")
}

function connectErrorHtml() {
  return `<div class="connect-error" id="connect-error" role="alert"${
    connectState.error ? "" : " hidden"
  }>${esc(connectState.error)}</div>`
}

function connectButton(action, label, options = {}) {
  const kind = options.danger ? " danger" : options.primary ? " primary" : ""
  return `<button type="button" class="btn${kind}" data-connect-action="${action}">${esc(label)}</button>`
}

function connectActions(items) {
  return `<div class="connect-actions">${items.join("")}</div>`
}

function renderConnectField(field) {
  if (field.hidden) return ""
  const key = esc(field.key)
  const label = `<div class="form-label">${esc(field.title || field.key)}${
    field.required ? ` <span class="req">*</span>` : ""
  }</div>`
  const desc = field.description ? `<div class="form-desc">${esc(field.description)}</div>` : ""
  const value = connectState.answers[field.key]
  if (field.type === "string" && field.options?.length) {
    const optionValues = new Set(field.options.map((option) => option.value))
    const isCustom = field.custom && value !== "" && value !== undefined && !optionValues.has(value)
    const customSelected = connectState.customSelected[field.key] === true || value === "__custom__" || isCustom
    const options = field.options
      .map(
        (option) => `<label class="form-option">
          <input type="radio" name="connect-${key}" value="${esc(option.value)}" data-connect-option="${key}" ${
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
          <input type="radio" name="connect-${key}" value="__custom__" data-connect-option="${key}" ${
            customSelected ? "checked" : ""
          } />
          <span class="opt-label">Other</span>
        </label>
        <input class="form-field-text" data-connect-custom="${key}" placeholder="Type a value" value="${esc(
          connectState.custom[field.key] || (isCustom ? value : ""),
        )}"${customSelected ? "" : " hidden"} />`
      : ""
    return `<div class="form-field connect-field" data-connect-field="${key}">${label}${desc}${options}${custom}</div>`
  }
  if (field.type === "string") {
    return `<div class="form-field connect-field" data-connect-field="${key}">${label}${desc}<input class="form-field-text" data-connect-text="${key}" value="${esc(
      value || "",
    )}" placeholder="${esc(field.placeholder || "")}" /></div>`
  }
  if (field.type === "boolean") {
    return `<div class="form-field connect-field" data-connect-field="${key}">${label}${desc}<label class="form-option"><input type="checkbox" data-connect-check="${key}" ${
      value ? "checked" : ""
    } /> <span class="opt-label">yes</span></label></div>`
  }
  if (field.type === "number" || field.type === "integer") {
    return `<div class="form-field connect-field" data-connect-field="${key}">${label}${desc}<input class="form-field-text" type="number" step="${
      field.type === "integer" ? "1" : "any"
    }" data-connect-text="${key}" value="${esc(value ?? "")}" /></div>`
  }
  if (field.type === "multiselect") {
    const selected = Array.isArray(value) ? value : []
    const options = (field.options || [])
      .map(
        (option) => `<label class="form-option">
          <input type="checkbox" data-connect-multi="${key}" value="${esc(option.value)}" ${
            selected.includes(option.value) ? "checked" : ""
          } />
          <span><span class="opt-label">${esc(option.label)}</span>${
            option.description ? `<span class="opt-desc">${esc(option.description)}</span>` : ""
          }</span>
        </label>`,
      )
      .join("")
    return `<div class="form-field connect-field" data-connect-field="${key}">${label}${desc}${options}</div>`
  }
  if (field.type === "external") {
    return `<div class="form-field connect-field" data-connect-field="${key}">${label}${desc}<a class="form-link" href="${esc(
      field.url,
    )}" target="_blank" rel="noreferrer">open</a><label class="form-option"><input type="checkbox" data-connect-check="${key}" ${
      value === true ? "checked" : ""
    } /> <span class="opt-label">I finished</span></label></div>`
  }
  return ""
}

function renderConnectList() {
  if (connectState.loading && !connectState.integrations.length) {
    return `<div class="keys-empty">loading integrations…</div>`
  }
  const integrations = connectFilteredIntegrations()
  const rows = integrations
    .map(
      (integration) => `<button type="button" class="connect-row" data-connect-integration="${esc(
        integration.id,
      )}">
        <span class="connect-name">${esc(integration.name || integration.id)}</span>
        <span class="connect-id">${esc(integration.id)}</span>
        <span class="connect-meta">${esc(connectRowMeta(integration))}</span>
      </button>`,
    )
    .join("")
  const empty = connectState.search ? "no integrations found" : "no integrations available"
  return `${rows || `<div class="keys-empty">${empty}</div>`}${connectErrorHtml()}`
}

function renderConnectDetail() {
  const integration = connectFindIntegration()
  if (!integration) return renderConnectList()
  const accounts = connectAccounts(integration)
  const accountRows = accounts
    .map((account, index) => {
      const active = index === 0
      const status = account.status ? `<span class="connect-warn">sign in required</span>` : ""
      const actions = account.id
        ? `<button type="button" class="connect-mini" data-connect-rename="${esc(
            account.id,
          )}">rename</button>
          <button type="button" class="connect-mini danger" data-connect-delete="${esc(
            account.id,
          )}">remove</button>`
        : ""
      return `<div class="connect-account">
        <button type="button" class="connect-account-main" data-connect-credential="${esc(account.id)}">
          <span class="connect-name">${esc(account.label || "account")}</span>
          <span class="connect-meta">${esc(account.method || "")}</span>
          ${active ? `<span class="connect-tag">active</span>` : ""}
          ${status}
        </button>
        ${actions}
      </div>`
    })
    .join("")
  const methodRows = connectMethods(integration)
    .map(
      (method) => `<button type="button" class="connect-method" data-connect-method="${esc(connectMethodID(method))}">
        <span class="connect-name">${esc(connectMethodLabel(method))}</span>
        <span class="connect-meta">${esc(method.type)}</span>
      </button>`,
    )
    .join("")
  const envRows = connectEnvMethods(integration)
    .map(
      (method) => `<div class="connect-env">
        <span class="connect-name">environment</span>
        <span class="connect-meta">${esc((method.names || []).join(", "))}</span>
      </div>`,
    )
    .join("")
  const accountsSection = accounts.length
    ? `<div class="connect-section">
        <div class="connect-section-head">connected accounts</div>
        ${accountRows}
      </div>`
    : ""
  const methodsSection =
    methodRows || envRows
      ? `<div class="connect-section">
          <div class="connect-section-head">add an account</div>
          ${methodRows}${envRows}
        </div>`
      : `<div class="connect-section">
          <div class="connect-section-head">add an account</div>
          <div class="keys-empty">no connection method is available</div>
        </div>`
  return `${accountsSection}${methodsSection}${connectErrorHtml()}`
}

function renderConnectForm() {
  const method = connectFindMethod()
  if (!method) return renderConnectDetail()
  const fields = (method.form || []).map(renderConnectField).join("")
  const key =
    method.type === "key"
      ? `<div class="form-field">
          <div class="form-label">API key <span class="req">*</span></div>
          <input id="connect-key" class="form-field-text" type="password" autocomplete="off" spellcheck="false" value="${esc(
            connectState.key,
          )}" />
        </div>`
      : ""
  return `<form id="connect-form" class="connect-form" novalidate>${fields}${key}${connectErrorHtml()}</form>`
}

function renderConnectOAuth() {
  const attempt = connectState.attempt || {}
  const codeMode = attempt.mode === "code"
  const paste = Boolean(attempt.paste)
  const control = codeMode
    ? `<div class="form-field">
        <div class="form-label">authorization code <span class="req">*</span></div>
        <input id="connect-code" class="form-field-text" autocomplete="off" spellcheck="false" placeholder="Paste the authorization code" value="${esc(
          connectState.code,
        )}" />
      </div>`
    : paste
      ? `<div class="form-field">
          <div class="form-label">redirect URL</div>
          <input id="connect-code" class="form-field-text" autocomplete="off" spellcheck="false" placeholder="Paste the URL the browser redirected to" value="${esc(
            connectState.code,
          )}" />
        </div>`
      : ""
  const hint = codeMode
    ? "Paste the code from the browser to finish."
    : paste
      ? "Waiting for authorization. If the browser cannot reach this machine, paste the redirect URL."
      : "Waiting for authorization…"
  const instructions = attempt.instructions
    ? `<div class="connect-instructions">${esc(attempt.instructions)}</div>`
    : ""
  const link = attempt.url
    ? `<a class="form-link" href="${esc(attempt.url)}" target="_blank" rel="noreferrer">${esc(
        attempt.url,
      )}</a>`
    : ""
  const busy = connectState.busy ? `<div class="connect-hint">${esc(connectState.busy)}</div>` : ""
  return `<div class="connect-section-head">authorization</div>
    ${instructions}${link}
    <div class="connect-hint">${esc(hint)}</div>
    ${busy}${control}${connectErrorHtml()}`
}

function renderConnectCommand() {
  const output = connectState.output || "Starting the authentication command…"
  return `<div class="connect-section-head">authentication command</div>
    <pre class="connect-output" id="connect-output">${esc(output)}</pre>
    <div class="connect-hint">Waiting for the command to finish…</div>
    ${connectErrorHtml()}`
}

function renderConnectRename() {
  return `<form id="connect-rename-form" class="connect-form" novalidate>
    <div class="form-field">
      <div class="form-label">account name <span class="req">*</span></div>
      <input id="connect-rename" class="form-field-text" autocomplete="off" value="${esc(
        connectState.label,
      )}" />
    </div>
    ${connectErrorHtml()}
  </form>`
}

function renderConnectDelete() {
  return `<div class="connect-text">Remove account "${esc(
    connectState.label || "account",
  )}"? The credential is deleted on the server.</div>${connectErrorHtml()}`
}

function renderConnectBusy() {
  return `<div class="connect-busy"><span class="connect-spinner">…</span> ${esc(
    connectState.busy || "Working…",
  )}</div>${connectErrorHtml()}`
}

function renderConnect() {
  if (!connectState.open) return
  const integration = connectFindIntegration()
  const method = connectFindMethod()
  let title = "connect"
  if (connectState.view === "rename") title = "rename account"
  else if (connectState.view === "delete") title = "remove account"
  else if (["form", "oauth", "command", "busy"].includes(connectState.view)) {
    title =
      method?.type === "key" && !method.label
        ? `Connect ${integration?.name || "the integration"}`
        : connectMethodLabel(method)
  } else if (integration) title = integration.name
  $("#connect-title").textContent = title
  $("#connect-search").hidden = connectState.view !== "list"

  let body = ""
  let actions = ""
  switch (connectState.view) {
    case "list":
      body = renderConnectList()
      actions = connectActions([connectButton("close", "close")])
      break
    case "detail":
      body = renderConnectDetail()
      actions = connectActions([connectButton("back", "back"), connectButton("close", "close")])
      break
    case "form": {
      body = renderConnectForm()
      const label = method?.type === "oauth" ? "start authorization" : "connect"
      actions = connectActions([
        connectButton("back", "back"),
        connectButton("submit", label, { primary: true }),
      ])
      break
    }
    case "oauth": {
      body = renderConnectOAuth()
      const attempt = connectState.attempt || {}
      const canComplete = attempt.mode === "code" || attempt.paste
      const canCopy = Boolean(attempt.url || attempt.instructions)
      actions = connectState.busy
        ? connectActions([])
        : connectActions([
            connectButton("cancel", "cancel"),
            ...(canCopy ? [connectButton("copy", "copy")] : []),
            ...(attempt.url ? [connectButton("open-url", "open link")] : []),
            ...(canComplete ? [connectButton("complete", "complete", { primary: true })] : []),
          ])
      break
    }
    case "command":
      body = renderConnectCommand()
      actions = connectActions([connectButton("cancel", "cancel")])
      break
    case "rename":
      body = renderConnectRename()
      actions = connectActions([
        connectButton("back", "back"),
        connectButton("save", "save", { primary: true }),
      ])
      break
    case "delete":
      body = renderConnectDelete()
      actions = connectActions([
        connectButton("back", "back"),
        connectButton("remove", "remove", { danger: true }),
      ])
      break
    default:
      body = renderConnectBusy()
      actions = connectActions([connectButton("close", "close")])
      break
  }
  const changedView = connectState.renderedView !== connectState.view
  $("#connect-body").innerHTML = body
  $("#connect-actions").innerHTML = actions
  if (changedView) $("#connect-body").scrollTop = 0
  connectState.renderedView = connectState.view
}

function connectNode(id) {
  return document.getElementById(id)
}

function focusConnect(selector) {
  document.querySelector(selector)?.focus?.()
}

function connectFocusable() {
  return [...document.querySelectorAll("#connect-wrap .connect-row, #connect-wrap .connect-method, #connect-wrap .connect-account-main")].filter(
    (node) => !node.disabled && !node.closest?.("[hidden]"),
  )
}

function handleConnectKeys(event) {
  if (event.key === "Enter" && !event.isComposing && document.activeElement === $("#connect-search")) {
    const first = connectFocusable()[0]
    if (first) {
      event.preventDefault()
      first.click()
    }
    return
  }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") {
    return
  }
  const rows = connectFocusable()
  if (!rows.length) return
  if (document.activeElement === $("#connect-search")) {
    if (event.key !== "ArrowDown") return
    event.preventDefault()
    rows[0].focus()
    return
  }
  const index = rows.indexOf(document.activeElement)
  if (index === -1) return
  event.preventDefault()
  if (event.key === "Home") {
    rows[0].focus()
    return
  }
  if (event.key === "End") {
    rows[rows.length - 1].focus()
    return
  }
  const step = event.key === "ArrowDown" ? 1 : -1
  rows[(index + step + rows.length) % rows.length].focus()
}

function rememberConnectFocus() {
  const active = document.activeElement
  connectReturnFocus =
    active && active !== document.body && typeof active.focus === "function" ? active : null
}

function restoreConnectFocus() {
  const target = connectReturnFocus
  connectReturnFocus = null
  if (target && target.isConnected !== false && target.offsetParent !== null) {
    target.focus()
    return
  }
  $("#input")?.focus()
}

function setConnectError(message) {
  connectState.error = message || ""
  const el = connectNode("connect-error")
  if (!el) return
  el.textContent = connectState.error
  el.hidden = !connectState.error
}

function stopConnectPolling() {
  clearTimeout(connectState.pollTimer)
  connectState.pollTimer = null
  connectState.attemptToken += 1
}

function cancelConnectAttempt() {
  const attempt = connectState.attempt
  const kind = connectState.attemptKind
  const integrationID = connectState.integrationID
  stopConnectPolling()
  connectState.attempt = null
  connectState.attemptKind = null
  connectState.oauthToken = null
  connectState.busy = ""
  if (!attempt?.attemptID || !kind) return
  api(
    `/api/integration/${encodeURIComponent(integrationID)}/connect/${kind}/${encodeURIComponent(
      attempt.attemptID,
    )}${connectLocation()}`,
    { method: "DELETE" },
  ).catch(() => {})
}

async function loadConnectIntegrations() {
  const token = ++connectState.loadToken
  connectState.loading = true
  try {
    const body = await api(`/api/integration${connectLocation()}`)
    if (token !== connectState.loadToken) return
    const list = body?.data ?? body
    connectState.integrations = Array.isArray(list) ? list : []
  } catch (error) {
    if (token !== connectState.loadToken) return
    connectState.integrations = []
    connectState.error = error.message
    if (connectState.open) toast(error.message, "error")
  } finally {
    if (token === connectState.loadToken) connectState.loading = false
  }
  if (connectState.open) renderConnect()
}

async function connectSucceeded(token = connectState.openToken) {
  const name = connectFindIntegration()?.name || "the integration"
  if (token === connectState.openToken) {
    stopConnectPolling()
    connectState.attempt = null
    connectState.attemptKind = null
    connectState.oauthToken = null
    connectState.busy = ""
    closeConnect()
  }
  toast(`Connected ${name}`)
  await loadConnectIntegrations()
  try {
    await refreshConfiguration()
  } catch {
    /* the connection succeeded even when the refresh fails */
  }
}

function connectAttemptFailed(message) {
  cancelConnectAttempt()
  connectState.view = "detail"
  connectState.error = message || "The authorization failed."
  renderConnect()
  focusConnect(".connect-method, .connect-account-main")
  toast(connectState.error, "error")
}

function openConnectIntegration(id) {
  const integration = connectFindIntegration(id)
  if (!integration) return
  connectState.integrationID = id
  connectState.methodID = null
  connectState.credentialID = null
  connectState.error = ""
  connectState.busy = ""
  connectState.output = ""
  connectState.attempt = null
  connectState.attemptKind = null
  connectState.oauthToken = null
  stopConnectPolling()
  const methods = connectMethods(integration)
  if (!connectAccounts(integration).length && methods.length === 1) {
    openConnectMethod(connectMethodID(methods[0]))
    return
  }
  connectState.view = "detail"
  renderConnect()
  focusConnect(".connect-account-main, .connect-method")
}

function openConnectMethod(methodID) {
  const method = (connectFindIntegration()?.methods || []).find((item) => connectMethodID(item) === methodID)
  if (!method) return
  cancelConnectAttempt()
  connectState.methodID = methodID
  connectState.credentialID = null
  connectState.error = ""
  connectState.busy = ""
  connectState.output = ""
  connectState.key = ""
  connectState.code = ""
  connectState.answers = connectAnswers(method.form || [])
  connectState.custom = {}
  connectState.customSelected = {}
  for (const field of method.form || []) {
    if (field.type !== "string" || !field.options?.length || !field.custom) continue
    const value = connectState.answers[field.key]
    if (value === "" || value === undefined) continue
    if (field.options.some((option) => option.value === value)) continue
    connectState.customSelected[field.key] = true
    if (value !== "__custom__") connectState.custom[field.key] = value
  }
  if (
    (method.type === "oauth" || method.type === "external" || method.type === "command") &&
    !(method.form || []).length
  ) {
    runConnectMethod()
    return
  }
  connectState.view = "form"
  renderConnect()
  focusConnect("#connect-key, #connect-form [data-connect-text], #connect-form [data-connect-option]")
}

function submitConnectMethod() {
  const method = connectFindMethod()
  if (!method) return
  let answer
  try {
    answer = connectCollectAnswer(method.form || [], connectState.answers, connectState.custom)
  } catch (error) {
    setConnectError(error.message)
    focusConnect("#connect-key, #connect-form [data-connect-text], #connect-form [data-connect-option]")
    return
  }
  setConnectError("")
  if (method.type === "key") {
    const key = (connectNode("connect-key")?.value ?? connectState.key).trim()
    if (!key) {
      setConnectError("Enter the API key.")
      connectNode("connect-key")?.focus()
      return
    }
    runConnectKey(key, answer)
    return
  }
  runConnectMethod(answer)
}

function runConnectMethod(answer = null) {
  const method = connectFindMethod()
  if (!method) return
  let values = answer
  if (!values) {
    try {
      values = connectCollectAnswer(method.form || [], connectState.answers, connectState.custom)
    } catch (error) {
      setConnectError(error.message)
      return
    }
  }
  if (method.type === "external") return runConnectExternal(values)
  if (method.type === "oauth") return startConnectOAuth(values)
  if (method.type === "command") return startConnectCommand()
}

async function runConnectKey(key, answer) {
  const token = connectState.openToken
  const integrationID = connectState.integrationID
  const payload = { key }
  if (Object.keys(answer || {}).length) payload.answer = answer
  connectState.busy = "Saving the credential…"
  connectState.view = "busy"
  renderConnect()
  try {
    await api(`/api/integration/${encodeURIComponent(integrationID)}/connect/key${connectLocation()}`, {
      method: "POST",
      body: JSON.stringify(payload),
    })
    await connectSucceeded(token)
  } catch (error) {
    if (token !== connectState.openToken || !connectState.open) return
    connectState.view = "form"
    connectState.busy = ""
    setConnectError(error.message)
    renderConnect()
    focusConnect("#connect-key, #connect-form [data-connect-text]")
  }
}

async function runConnectExternal(answer) {
  const token = connectState.openToken
  const integrationID = connectState.integrationID
  const method = connectFindMethod()
  const payload = { methodID: method?.id }
  if (Object.keys(answer || {}).length) payload.answer = answer
  connectState.busy = "Waiting for the authentication…"
  connectState.view = "busy"
  renderConnect()
  try {
    await api(`/api/integration/${encodeURIComponent(integrationID)}/connect/external${connectLocation()}`, {
      method: "POST",
      body: JSON.stringify(payload),
    })
    await connectSucceeded(token)
  } catch (error) {
    if (token !== connectState.openToken || !connectState.open) return
    connectState.view = (method?.form || []).length ? "form" : "detail"
    connectState.busy = ""
    setConnectError(error.message)
    renderConnect()
    focusConnect("#connect-form [data-connect-text], #connect-form [data-connect-option], .connect-method")
    toast(error.message, "error")
  }
}

async function startConnectOAuth(answer) {
  const token = connectState.openToken
  const integrationID = connectState.integrationID
  const method = connectFindMethod()
  const payload = { methodID: method?.id }
  if (Object.keys(answer || {}).length) payload.answer = answer
  connectState.busy = "Starting authorization…"
  connectState.view = "busy"
  renderConnect()
  try {
    const body = await api(`/api/integration/${encodeURIComponent(integrationID)}/connect/oauth${connectLocation()}`, {
      method: "POST",
      body: JSON.stringify(payload),
    })
    const attempt = body.data || body
    if (!attempt?.attemptID) throw new Error("The server did not start an authorization attempt.")
    if (token !== connectState.openToken || !connectState.open) {
      api(
        `/api/integration/${encodeURIComponent(integrationID)}/connect/oauth/${encodeURIComponent(
          attempt.attemptID,
        )}${connectLocation()}`,
        { method: "DELETE" },
      ).catch(() => {})
      return
    }
    connectState.attempt = attempt
    connectState.attemptKind = "oauth"
    connectState.code = ""
    connectState.error = ""
    connectState.busy = ""
    connectState.view = "oauth"
    renderConnect()
    const codeField = connectNode("connect-code")
    if (codeField) codeField.focus()
    else focusConnect(".connect-body .form-link, [data-connect-action='cancel']")
    connectState.oauthToken = token
    if (attempt.mode !== "code") pollConnectOAuth()
  } catch (error) {
    if (token !== connectState.openToken || !connectState.open) return
    connectState.view = (method?.form || []).length ? "form" : "detail"
    connectState.busy = ""
    setConnectError(error.message)
    renderConnect()
    focusConnect("#connect-form [data-connect-text], #connect-form [data-connect-option], .connect-method")
    toast(error.message, "error")
  }
}

function pollConnectOAuth() {
  stopConnectPolling()
  const attempt = connectState.attempt
  if (!attempt) return
  const integrationID = connectState.integrationID
  const token = ++connectState.attemptToken
  connectState.pollTimer = setTimeout(async () => {
    if (token !== connectState.attemptToken || !connectState.open) return
    try {
      const body = await api(
        `/api/integration/${encodeURIComponent(integrationID)}/connect/oauth/${encodeURIComponent(
          attempt.attemptID,
        )}${connectLocation()}`,
      )
      if (token !== connectState.attemptToken) return
      const status = body.data || {}
      if (status.status === "pending") {
        pollConnectOAuth()
        return
      }
      if (status.status === "complete") {
        await connectSucceeded()
        return
      }
      connectAttemptFailed(
        status.status === "failed" ? status.message || "Authorization failed." : "Authorization expired",
      )
    } catch (error) {
      if (token !== connectState.attemptToken) return
      connectAttemptFailed(error.message)
    }
  }, CONNECT_POLL_MS)
}

async function completeConnectOAuth() {
  const attempt = connectState.attempt
  if (!attempt || connectState.busy) return
  const token = connectState.oauthToken ?? connectState.openToken
  const code = (connectNode("connect-code")?.value ?? connectState.code).trim()
  if (!code) {
    setConnectError("Enter the authorization code or redirect URL.")
    connectNode("connect-code")?.focus()
    return
  }
  connectState.code = code
  setConnectError("")
  connectState.busy = "Completing authorization…"
  renderConnect()
  try {
    await api(
      `/api/integration/${encodeURIComponent(connectState.integrationID)}/connect/oauth/${encodeURIComponent(
        attempt.attemptID,
      )}/complete${connectLocation()}`,
      { method: "POST", body: JSON.stringify({ code }) },
    )
    if (attempt.mode === "code") {
      await connectSucceeded(token)
      return
    }
    connectState.busy = "Waiting for the result…"
    renderConnect()
    pollConnectOAuth()
  } catch (error) {
    if (token !== connectState.openToken || !connectState.open) return
    connectState.busy = ""
    setConnectError(error.message)
    renderConnect()
    focusConnect("#connect-code")
  }
}

async function startConnectCommand() {
  const token = connectState.openToken
  const integrationID = connectState.integrationID
  const method = connectFindMethod()
  connectState.busy = "Starting the authentication command…"
  connectState.view = "busy"
  renderConnect()
  try {
    const body = await api(`/api/integration/${encodeURIComponent(integrationID)}/connect/command${connectLocation()}`, {
      method: "POST",
      body: JSON.stringify({ methodID: method?.id }),
    })
    const attempt = body.data || body
    if (!attempt?.attemptID) throw new Error("The server did not start an authentication command.")
    if (token !== connectState.openToken || !connectState.open) {
      api(
        `/api/integration/${encodeURIComponent(integrationID)}/connect/command/${encodeURIComponent(
          attempt.attemptID,
        )}${connectLocation()}`,
        { method: "DELETE" },
      ).catch(() => {})
      return
    }
    connectState.attempt = attempt
    connectState.attemptKind = "command"
    connectState.output = ""
    connectState.error = ""
    connectState.busy = ""
    connectState.view = "command"
    renderConnect()
    focusConnect("[data-connect-action='cancel']")
    pollConnectCommand()
  } catch (error) {
    if (token !== connectState.openToken || !connectState.open) return
    connectState.view = (method?.form || []).length ? "form" : "detail"
    connectState.busy = ""
    setConnectError(error.message)
    renderConnect()
    focusConnect("#connect-form [data-connect-text], #connect-form [data-connect-option], .connect-method")
    toast(error.message, "error")
  }
}

function pollConnectCommand() {
  stopConnectPolling()
  const attempt = connectState.attempt
  if (!attempt) return
  const integrationID = connectState.integrationID
  const token = ++connectState.attemptToken
  connectState.pollTimer = setTimeout(async () => {
    if (token !== connectState.attemptToken || !connectState.open) return
    try {
      const body = await api(
        `/api/integration/${encodeURIComponent(integrationID)}/connect/command/${encodeURIComponent(
          attempt.attemptID,
        )}${connectLocation()}`,
      )
      if (token !== connectState.attemptToken) return
      const status = body.data || {}
      if (status.status === "pending") {
        if (status.message && status.message !== connectState.output) {
          connectState.output = status.message
          renderConnect()
          const output = connectNode("connect-output")
          if (output) output.scrollTop = output.scrollHeight
        }
        pollConnectCommand()
        return
      }
      if (status.status === "complete") {
        await connectSucceeded()
        return
      }
      connectAttemptFailed(
        status.status === "failed"
          ? status.message || "The authentication command failed."
          : "Authentication expired",
      )
    } catch (error) {
      if (token !== connectState.attemptToken) return
      connectAttemptFailed(error.message)
    }
  }, CONNECT_POLL_MS)
}

async function activateConnectCredential(id) {
  connectState.error = ""
  try {
    await api(`/api/credential/${encodeURIComponent(id)}/activate`, { method: "POST" })
    await loadConnectIntegrations()
    try {
      await refreshConfiguration()
    } catch {
      /* the account is active even when the refresh fails */
    }
    if (connectState.open) focusConnect(".connect-account-main, .connect-method")
    toast("Account activated")
  } catch (error) {
    setConnectError(error.message)
    renderConnect()
    toast(error.message, "error")
  }
}

function chooseConnectCredential(id) {
  const accounts = connectAccounts()
  const index = accounts.findIndex((account) => account.id === id)
  if (index === -1) return
  const account = accounts[index]
  if (account.status) {
    if (account.method) openConnectMethod(account.method)
    return
  }
  if (index === 0) return
  activateConnectCredential(id)
}

function renameConnectCredential(id) {
  const account = connectAccounts().find((item) => item.id === id)
  if (!account) return
  connectState.credentialID = id
  connectState.label = account.label || ""
  connectState.error = ""
  connectState.view = "rename"
  renderConnect()
  focusConnect("#connect-rename")
}

async function saveConnectRename() {
  const id = connectState.credentialID
  const label = (connectNode("connect-rename")?.value ?? connectState.label).trim()
  if (!label) {
    setConnectError("Enter an account name.")
    connectNode("connect-rename")?.focus()
    return
  }
  try {
    await api(`/api/credential/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ label }),
    })
    connectState.view = "detail"
    connectState.credentialID = null
    connectState.error = ""
    await loadConnectIntegrations()
    if (connectState.open) focusConnect(".connect-account-main, .connect-method")
    toast("Account renamed")
  } catch (error) {
    setConnectError(error.message)
    renderConnect()
  }
}

function openDeleteConnectCredential(id) {
  const account = connectAccounts().find((item) => item.id === id)
  if (!account) return
  connectState.credentialID = id
  connectState.label = account.label || ""
  connectState.error = ""
  connectState.view = "delete"
  renderConnect()
  focusConnect("[data-connect-action='remove']")
}

async function removeConnectCredential() {
  const id = connectState.credentialID
  if (!id) return
  try {
    await api(`/api/credential/${encodeURIComponent(id)}`, { method: "DELETE" })
    connectState.view = "detail"
    connectState.credentialID = null
    connectState.error = ""
    await loadConnectIntegrations()
    try {
      await refreshConfiguration()
    } catch {
      /* the account is removed even when the refresh fails */
    }
    if (connectState.open) focusConnect(".connect-account-main, .connect-method")
    toast("Account removed")
  } catch (error) {
    setConnectError(error.message)
    renderConnect()
  }
}

function openConnectUrl() {
  const url = connectState.attempt?.url
  if (!url) return
  try {
    const link = document.createElement("a")
    link.href = url
    link.target = "_blank"
    link.rel = "noopener"
    document.body.appendChild(link)
    link.click()
    link.remove()
  } catch (error) {
    toast(error.message, "error")
  }
}

function connectCopyText(attempt) {
  const instructions = String(attempt?.instructions || "")
  const code = /code/i.test(instructions)
    ? instructions.match(/\b[A-Z0-9]{4,}(?:-[A-Z0-9]{4,})+\b/i)
    : null
  return code?.[0] || attempt?.url || instructions
}

async function copyConnectDetails() {
  const text = connectCopyText(connectState.attempt || {})
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    toast("copied")
  } catch (error) {
    toast(error.message, "error")
  }
}

function goBackConnect() {
  const view = connectState.view
  if (view === "list") {
    closeConnect()
    return
  }
  if (view === "detail") {
    connectState.integrationID = null
    connectState.methodID = null
    connectState.error = ""
    connectState.view = "list"
    renderConnect()
    $("#connect-search")?.focus()
    return
  }
  cancelConnectAttempt()
  connectState.view = "detail"
  connectState.methodID = null
  connectState.credentialID = null
  connectState.error = ""
  connectState.busy = ""
  connectState.output = ""
  renderConnect()
  focusConnect(".connect-method, .connect-account-main")
}

function closeConnect() {
  const wrap = $("#connect-wrap")
  const wasOpen = connectState.open
  connectState.openToken += 1
  cancelConnectAttempt()
  connectState.open = false
  connectState.view = "list"
  connectState.renderedView = null
  connectState.search = ""
  connectState.error = ""
  connectState.busy = ""
  connectState.key = ""
  connectState.code = ""
  connectState.answers = {}
  connectState.custom = {}
  connectState.customSelected = {}
  wrap.hidden = true
  if (wasOpen) restoreConnectFocus()
}

async function openConnect(argument = "") {
  const token = ++connectState.openToken
  closePromptMenu()
  rememberConnectFocus()
  cancelConnectAttempt()
  connectState.open = true
  connectState.view = "list"
  connectState.renderedView = null
  connectState.loading = true
  connectState.integrationID = null
  connectState.methodID = null
  connectState.credentialID = null
  connectState.error = ""
  connectState.busy = ""
  connectState.output = ""
  connectState.search = ""
  connectState.key = ""
  connectState.code = ""
  connectState.answers = {}
  connectState.custom = {}
  connectState.customSelected = {}
  const wrap = $("#connect-wrap")
  wrap.hidden = false
  const search = $("#connect-search")
  search.value = ""
  renderConnect()
  search.focus()
  await loadConnectIntegrations()
  if (token !== connectState.openToken || !connectState.open) return
  const wanted = String(argument || "").trim()
  if (!wanted) return
  const query = wanted.toLowerCase()
  const match =
    connectState.integrations.find(
      (item) =>
        String(item.id).toLowerCase() === query || String(item.name).toLowerCase() === query,
    ) ||
    connectState.integrations.find(
      (item) =>
        String(item.id).toLowerCase().startsWith(query) ||
        String(item.name).toLowerCase().startsWith(query),
    )
  if (match) {
    openConnectIntegration(match.id)
    return
  }
  connectState.search = wanted
  search.value = wanted
  renderConnect()
}

function syncConnectForm() {
  const method = connectFindMethod()
  if (!method) return
  const wrappers = [...document.querySelectorAll("[data-connect-field]")]
  for (const wrapper of wrappers) {
    const field = (method.form || []).find((item) => item.key === wrapper.dataset.connectField)
    if (!field) continue
    const active = connectFieldActive(field, connectState.answers)
    wrapper.hidden = !active
    if (!active) continue
    if (field.type === "string" && field.options?.length && field.custom) {
      const custom = wrapper.querySelector("[data-connect-custom]")
      if (custom) custom.hidden = connectState.customSelected[field.key] !== true
    }
  }
}

function handleConnectSearch(event) {
  connectState.search = event.target.value
  renderConnect()
  $("#connect-body").scrollTop = 0
}

function handleConnectInput(event) {
  const target = event.target
  if (target.id === "connect-key") {
    connectState.key = target.value
    setConnectError("")
    return
  }
  if (target.id === "connect-code") {
    connectState.code = target.value
    setConnectError("")
    return
  }
  if (target.id === "connect-rename") {
    connectState.label = target.value
    setConnectError("")
    return
  }
  if (target.dataset.connectText) {
    connectState.answers[target.dataset.connectText] = target.value
    syncConnectForm()
    setConnectError("")
    return
  }
  if (target.dataset.connectCustom) {
    const key = target.dataset.connectCustom
    connectState.custom[key] = target.value
    connectState.customSelected[key] = true
    connectState.answers[key] = target.value
    syncConnectForm()
    setConnectError("")
  }
}

function handleConnectChange(event) {
  const target = event.target
  if (target.dataset.connectOption) {
    const key = target.dataset.connectOption
    connectState.answers[key] = target.value
    connectState.customSelected[key] = target.value === "__custom__"
    syncConnectForm()
    setConnectError("")
    return
  }
  if (target.dataset.connectCheck) {
    connectState.answers[target.dataset.connectCheck] = target.checked
    syncConnectForm()
    setConnectError("")
    return
  }
  if (target.dataset.connectMulti) {
    const key = target.dataset.connectMulti
    const values = new Set(connectState.answers[key] || [])
    if (target.checked) values.add(target.value)
    else values.delete(target.value)
    connectState.answers[key] = [...values]
    syncConnectForm()
    setConnectError("")
  }
}

function handleConnectSubmit(event) {
  if (event.target.id === "connect-form") {
    event.preventDefault()
    submitConnectMethod()
    return
  }
  if (event.target.id === "connect-rename-form") {
    event.preventDefault()
    saveConnectRename()
  }
}

function handleConnectEnter(event) {
  if (event.key !== "Enter" || event.isComposing || event.target.tagName === "TEXTAREA") return
  if (event.target.closest("#connect-form")) {
    event.preventDefault()
    submitConnectMethod()
    return
  }
  if (event.target.closest("#connect-rename-form")) {
    event.preventDefault()
    saveConnectRename()
  }
}

function handleConnectBodyClick(event) {
  const integration = event.target.closest("[data-connect-integration]")
  if (integration) {
    openConnectIntegration(integration.dataset.connectIntegration)
    return
  }
  const method = event.target.closest("[data-connect-method]")
  if (method) {
    openConnectMethod(method.dataset.connectMethod)
    return
  }
  const credential = event.target.closest("[data-connect-credential]")
  if (credential) {
    chooseConnectCredential(credential.dataset.connectCredential)
    return
  }
  const rename = event.target.closest("[data-connect-rename]")
  if (rename) {
    renameConnectCredential(rename.dataset.connectRename)
    return
  }
  const remove = event.target.closest("[data-connect-delete]")
  if (remove) openDeleteConnectCredential(remove.dataset.connectDelete)
}

function handleConnectActions(event) {
  const button = event.target.closest("[data-connect-action]")
  if (!button) return
  switch (button.dataset.connectAction) {
    case "close":
      closeConnect()
      break
    case "back":
      goBackConnect()
      break
    case "submit":
      submitConnectMethod()
      break
    case "complete":
      completeConnectOAuth()
      break
    case "cancel":
      cancelConnectAttempt()
      connectState.view = "detail"
      connectState.error = ""
      renderConnect()
      focusConnect(".connect-method, .connect-account-main")
      break
    case "open-url":
      openConnectUrl()
      break
    case "copy":
      copyConnectDetails()
      break
    case "save":
      saveConnectRename()
      break
    case "remove":
      removeConnectCredential()
      break
  }
}

$("#connect-x").addEventListener("click", closeConnect)
$("#connect-wrap").addEventListener("click", (event) => {
  if (event.target === $("#connect-wrap")) closeConnect()
})
$("#connect-wrap").addEventListener("keydown", handleConnectKeys)
$("#connect-search").addEventListener("input", handleConnectSearch)
$("#connect-body").addEventListener("click", handleConnectBodyClick)
$("#connect-body").addEventListener("input", handleConnectInput)
$("#connect-body").addEventListener("change", handleConnectChange)
$("#connect-body").addEventListener("submit", handleConnectSubmit)
$("#connect-body").addEventListener("keydown", handleConnectEnter)
$("#connect-actions").addEventListener("click", handleConnectActions)
