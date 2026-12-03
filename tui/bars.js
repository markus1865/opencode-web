// Pure rules for the two TUI bars and their hazard stripe pattern.
// The web client uses workbarState and thinkbarState from public/lib.js.
import { thinkbarState, workbarState } from "../public/lib.js"

export const STRIPE_ORANGE = "orange"
export const STRIPE_INK = "ink"
export const DEFAULT_STRIPE_RATIO = 3
export const BAR_ROWS = 2

// The global bar follows every session. The session bar follows the open one.
export function barStates({ sessions, currentID, statusOf, pendingOf }) {
  const list = Array.isArray(sessions) ? sessions : []
  const running = list.filter((session) => statusOf(session.id) === "running").length
  const waitingAnywhere = list.some((session) => pendingOf(session.id))
  const currentIsRunning = currentID ? statusOf(currentID) === "running" : false
  const currentIsWaiting = currentID ? pendingOf(currentID) : false
  return {
    global: workbarState(running, waitingAnywhere),
    session: thinkbarState(currentIsRunning, currentIsWaiting),
  }
}

// One band is a run of columns. Orange and ink bands alternate.
export function stripeBands(width, ratio = DEFAULT_STRIPE_RATIO) {
  const columns = Math.max(0, Math.floor(Number(width) || 0))
  const band = Math.max(1, Math.floor(Number(ratio) || DEFAULT_STRIPE_RATIO))
  return Array.from({ length: columns }, (_, index) =>
    Math.floor(index / band) % 2 === 0 ? STRIPE_ORANGE : STRIPE_INK,
  )
}
