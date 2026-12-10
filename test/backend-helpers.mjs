import fs from "node:fs"

const head = fs.readFileSync(new URL("../public/js/parts/01-head.js", import.meta.url), "utf8")

// The real backend helpers from the app head, for harnesses that run a slice of the app.
// A harness state without a copilot entry behaves like an OpenCode-only setup.
export const backendHelpers = `${head.slice(head.indexOf("const COPILOT_PROVIDER"), head.indexOf("/* --------------------------------- helpers"))}
function renderBackend() {}
function loadBackends() {}
`
