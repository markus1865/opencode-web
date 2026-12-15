const file = new URL(location.href).searchParams.get("path") || ""
const pathLabel = document.querySelector("#path")
const message = document.querySelector("#message")
const source = document.querySelector("#source")
pathLabel.textContent = file

function showSource(text) {
  const match = /^#L(\d+)(?:-L?(\d+))?$/i.exec(location.hash)
  const start = match ? Number(match[1]) : 0
  const end = match ? Number(match[2] || match[1]) : 0
  const fragment = document.createDocumentFragment()
  text.split("\n").forEach((value, index) => {
    const line = document.createElement("span")
    line.className = "line"
    line.id = `L${index + 1}`
    if (index + 1 >= start && index + 1 <= end) line.classList.add("selected")
    const number = document.createElement("span")
    number.className = "number"
    number.textContent = String(index + 1)
    line.append(number, document.createTextNode(value))
    fragment.append(line)
  })
  source.replaceChildren(fragment)
  if (start) document.getElementById(`L${start}`)?.scrollIntoView({ block: "center" })
}

async function load() {
  message.textContent = "Loading…"
  try {
    const response = await fetch(`/source/data?path=${encodeURIComponent(file)}`)
    if (response.status === 401) {
      source.replaceChildren()
      message.textContent = "Reload this page and sign in with your OpenCode Web user name and password."
      return
    }
    if (!response.ok) throw new Error(await response.text())
    const data = await response.json()
    message.textContent = ""
    showSource(data.text)
  } catch (error) { message.textContent = error.message }
}

window.addEventListener("hashchange", load)
load()
