// Builds the Copy diagnostics text. The builder reads only the named
// fields in the input. Secret values, file paths, user names, and session
// titles cannot enter the text, because no input field carries them.
function singleLine(value) {
  return String(value ?? "unknown").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim()
}

function yesNo(value) {
  return value ? "yes" : "no"
}

export function formatVersionLabel(version, commit, dirty) {
  const base = singleLine(version) || "unknown"
  const short = singleLine(commit)
  if (!short || short === "unknown") return dirty ? `${base}+dirty` : base
  return dirty ? `${base}+${short}.dirty` : `${base}+${short}`
}

export function buildDiagnostics(input = {}) {
  const access = input.access || {}
  const backends = input.backends || {}
  const copilot = backends.copilot || {}
  const sourceViewer = input.sourceViewer || {}
  const roots = Number.isInteger(sourceViewer.count) && sourceViewer.count > 0 ? sourceViewer.count : 0
  const browser = singleLine(input.browser).slice(0, 200) || "unknown"
  return {
    "opencode-web": formatVersionLabel(input.webVersion, input.gitCommit, Boolean(input.dirty)),
    "node": singleLine(input.nodeVersion),
    "platform": `${singleLine(input.platform)} ${singleLine(input.arch)}`,
    "time": singleLine(input.time),
    "opencode backend": backends.opencode ? "available" : "unavailable",
    "copilot cli": copilot.state ? singleLine(copilot.state) : "off",
    "copilot connected": yesNo(copilot.connected),
    "browser login": access.enabled ? "required" : "off",
    "browser password": access.passwordSet ? "set" : "not set",
    "setup pending": yesNo(access.setupPending),
    "source viewer": roots ? `on (${roots} director${roots === 1 ? "y" : "ies"}, paths omitted)` : "off",
    "browser": browser,
  }
}

export function formatDiagnostics(diagnostics) {
  return Object.entries(diagnostics)
    .map(([key, value]) => `${key}: ${value}`)
    .join("\n") + "\n"
}
