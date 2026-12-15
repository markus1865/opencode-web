const file = new URL(location.href).searchParams.get("path") || ""
const pathLabel = document.querySelector("#path")
const message = document.querySelector("#message")
const login = document.querySelector("#login")
const token = document.querySelector("#token")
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
    const session = sessionStorage.getItem("sourceViewerSession") || ""
    const response = await fetch(`/source/data?path=${encodeURIComponent(file)}`, {
      headers: { authorization: `Bearer ${session}` },
    })
    if (response.status === 401) {
      login.hidden = false
      message.textContent = "Unlock the viewer to read this file."
      return
    }
    if (!response.ok) throw new Error(await response.text())
    const data = await response.json()
    login.hidden = true
    message.textContent = ""
    showSource(data.text)
  } catch (error) { message.textContent = error.message }
}

login.addEventListener("submit", async (event) => {
  event.preventDefault()
  try {
    const response = await fetch("/source/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: token.value }),
    })
    token.value = ""
    if (!response.ok) throw new Error(await response.text())
    sessionStorage.setItem("sourceViewerSession", (await response.json()).session)
    await load()
  } catch (error) { message.textContent = error.message }
})

window.addEventListener("hashchange", load)
load()
