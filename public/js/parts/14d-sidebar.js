/* --------------------------------- sidebar --------------------------------- */

const SIDEBAR_HIDDEN_CLASS = "sidebar-hidden"
const SIDEBAR_DRAG_CLASS = "side-dragging"
const SIDEBAR_DEFAULT_WIDTH = 272
const NARROW_LAYOUT_PX = 820

let sidebarDrag = null

function appElement() {
  return $(".app")
}

function applySidebarWidth(width) {
  document.documentElement.style.setProperty("--sidebar-width", `${clampSidebarWidth(width)}px`)
}

function setSidebarWidth(width) {
  const value = clampSidebarWidth(width)
  applySidebarWidth(value)
  config.sidebarWidth = value
  storeClientSetting({ sidebarWidth: value })
}

function currentSidebarWidth() {
  return clampSidebarWidth($("#sidebar").getBoundingClientRect().width)
}

function setSidebarHidden(hidden) {
  appElement().classList.toggle(SIDEBAR_HIDDEN_CLASS, hidden)
}

function toggleSidebar() {
  if (window.innerWidth <= NARROW_LAYOUT_PX) {
    setSidebar(!$("#sidebar").classList.contains("open"))
    return
  }
  const hidden = appElement().classList.toggle(SIDEBAR_HIDDEN_CLASS)
  storeClientSetting({ sidebarVisible: !hidden })
}

function startSidebarDrag(event) {
  if (event.button !== 0) return
  const grip = event.currentTarget
  grip.setPointerCapture(event.pointerId)
  sidebarDrag = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startWidth: currentSidebarWidth(),
  }
  document.documentElement.classList.add(SIDEBAR_DRAG_CLASS)
}

function moveSidebarDrag(event) {
  if (!sidebarDrag || event.pointerId !== sidebarDrag.pointerId) return
  applySidebarWidth(sidebarDrag.startWidth - (event.clientX - sidebarDrag.startX))
}

function finishSidebarDrag(event) {
  if (!sidebarDrag || event.pointerId !== sidebarDrag.pointerId) return
  const grip = event.currentTarget
  if (grip.hasPointerCapture(event.pointerId)) grip.releasePointerCapture(event.pointerId)
  sidebarDrag = null
  document.documentElement.classList.remove(SIDEBAR_DRAG_CLASS)
}

function saveSidebarDrag(event) {
  if (!sidebarDrag) return
  finishSidebarDrag(event)
  setSidebarWidth(currentSidebarWidth())
}

function resetSidebarWidth() {
  setSidebarWidth(SIDEBAR_DEFAULT_WIDTH)
}

setSidebarHidden(!config.sidebarVisible)

$("#side-grip").addEventListener("pointerdown", startSidebarDrag)
$("#side-grip").addEventListener("pointermove", moveSidebarDrag)
$("#side-grip").addEventListener("pointerup", saveSidebarDrag)
$("#side-grip").addEventListener("pointercancel", finishSidebarDrag)
$("#side-grip").addEventListener("dblclick", resetSidebarWidth)
