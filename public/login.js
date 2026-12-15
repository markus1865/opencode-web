const status = document.querySelector("#status")
const token = new URLSearchParams(location.hash.slice(1)).get("login") || ""
// Remove the token from the address and history before any network request.
history.replaceState(null, "", "/login")

async function signIn() {
  if (!token) return
  status.textContent = "Signing in…"
  try {
    const response = await fetch("/web/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    })
    if (!response.ok) throw new Error("login failed")
    location.replace("/")
  } catch {
    status.textContent = "The login link is invalid, expired, or already used. Restart opencode-web in the terminal to print a new login link."
  }
}

signIn()
