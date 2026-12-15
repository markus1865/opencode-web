export const escapeHtml = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char],
  )

export const attr = (value) => String(value ?? "").replace(/&/g, "&amp;").replace(/"/g, "&quot;")

const pad = (value) => String(value).padStart(2, "0")

export function stamp(ms) {
  if (!ms) return ""
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return ""
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  const today = new Date()
  if (date.toDateString() === today.toDateString()) return time
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`
}

export function ago(ms) {
  if (!ms) return ""
  const diff = Date.now() - ms
  if (diff < 60_000) return "now"
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h`
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)}d`
  return `${Math.floor(diff / 7 / 86_400_000)}w`
}

const formatUnit = (value, suffix) => `${value.toFixed(1).replace(/\.0$/, "")}${suffix}`

export function fmtNum(value) {
  const number = Number(value || 0)
  if (number < 1000) return String(number)
  if (number < 1_000_000) return formatUnit(number / 1000, "k")
  return formatUnit(number / 1_000_000, "m")
}

const tokenCount = (value) => {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : 0
}

export function contextTokens(tokens) {
  const cache = tokens?.cache || {}
  return (
    tokenCount(tokens?.input) +
    tokenCount(tokens?.output) +
    tokenCount(tokens?.reasoning) +
    tokenCount(cache.read) +
    tokenCount(cache.write)
  )
}

export function contextMeter(tokens, limit, name) {
  const used = contextTokens(tokens)
  const size = tokenCount(limit)
  const percent = size ? Math.round((used / size) * 100) : 0
  if (!percent) return ""
  const tone = percent >= 90 ? " bad" : percent >= 70 ? " warn" : ""
  const label = name ? ` · ${name}` : ""
  const title = `${used} of ${size} tokens · ${percent}%${label}`
  const sizeLabel = `${fmtNum(used)}/${fmtNum(size)}`
  const openTag = `<span class="context${tone}" title="${escapeHtml(title)}">`
  return `${openTag}${sizeLabel} · ${percent}%</span>`
}

export function fullStamp(ms) {
  if (!ms) return ""
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return ""
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}:${pad(date.getSeconds())}`
}

export function formatDuration(ms) {
  const value = Math.max(0, Math.round(ms))
  if (value < 1000) return `${value}ms`
  if (value < 60_000) return `${(value / 1000).toFixed(1)}s`
  if (value < 3_600_000) {
    return `${Math.floor(value / 60_000)}m ${Math.floor((value % 60_000) / 1000)}s`
  }
  if (value < 86_400_000) {
    return `${Math.floor(value / 3_600_000)}h ${Math.floor((value % 3_600_000) / 60_000)}m`
  }
  return `${Math.floor(value / 86_400_000)}d ${Math.floor((value % 86_400_000) / 3_600_000)}h`
}

export function titleCase(value) {
  return String(value ?? "").replace(/\b\w/g, (char) => char.toUpperCase())
}

export function effortLabel(id) {
  const labels = {
    default: "Default",
    minimal: "Minimal",
    low: "Low",
    medium: "Medium",
    high: "High",
    xhigh: "Extra high",
    max: "Max",
  }
  return labels[id] || titleCase(id)
}

export function effortOptions(variantIDs) {
  const order = ["default", "minimal", "low", "medium", "high", "xhigh", "max"]
  const ids = [...new Set(["default", ...variantIDs])]
  return ids.sort((left, right) => {
    const leftIndex = order.indexOf(left)
    const rightIndex = order.indexOf(right)
    return (leftIndex === -1 ? 99 : leftIndex) - (rightIndex === -1 ? 99 : rightIndex)
  })
}

export function selectableModels(models) {
  return (models || []).filter(
    (model) =>
      model?.id &&
      model?.providerID &&
      model.enabled !== false &&
      // Some providers omit the type. A model without a type is a chat model.
      (!model.type || model.type === "chat"),
  )
}

const modelLabel = (model) => model.name || model.id

export function compareModels(left, right) {
  return modelLabel(left).localeCompare(modelLabel(right))
}

export function promptTime(session) {
  return session.time?.busy || session.time?.created || 0
}

export function sortByPrompted(left, right) {
  return promptTime(right) - promptTime(left)
}

const paletteGroupOrder = ["sessions", "commands", "files", "skills"]
const paletteGroupLimit = 20
const paletteDefaultGroups = ["sessions", "commands"]

const paletteMatches = (entry, query) => {
  const fields = [entry.label, entry.detail, ...(entry.keywords || [])]
  return fields.some((field) => String(field ?? "").toLowerCase().includes(query))
}

export function filterPalette(entries, query) {
  const text = String(query ?? "").trim().toLowerCase()
  const groups = paletteGroupOrder.map((group) => ({ group, items: [] }))
  const buckets = new Map(groups.map((bucket) => [bucket.group, bucket]))
  for (const entry of entries || []) {
    const bucket = buckets.get(entry?.group)
    if (!bucket) continue
    if (!text && !paletteDefaultGroups.includes(bucket.group)) continue
    if (text && !paletteMatches(entry, text)) continue
    if (bucket.items.length >= paletteGroupLimit) continue
    bucket.items.push(entry)
  }
  return groups.filter((bucket) => bucket.items.length)
}

const WEEK_MS = 7 * 86_400_000

export function isOlderThanWeek(session, now = Date.now()) {
  return now - promptTime(session) > WEEK_MS
}

export function addRecentDir(directory, directories, limit = 12) {
  if (!directory || !directory.startsWith("/")) return directories
  return [directory, ...directories.filter((value) => value !== directory)].slice(0, limit)
}

export function parseLineRange(value) {
  const match = String(value ?? "")
    .trim()
    .match(/^L?(\d+)(?:-L?(\d+))?$/i)
  if (!match) return null
  const start = Number(match[1])
  const end = match[2] ? Number(match[2]) : null
  if (!Number.isSafeInteger(start) || start < 1) return null
  if (end === null) return { start, end: null }
  if (!Number.isSafeInteger(end) || end < 1) return null
  return { start: Math.min(start, end), end: Math.max(start, end) }
}

export function mentionQuery(value) {
  const text = String(value ?? "")
  const hash = text.indexOf("#")
  if (hash === -1) return { path: text, range: null }
  const range = parseLineRange(text.slice(hash + 1))
  if (!range) return { path: text, range: null }
  return { path: text.slice(0, hash), range }
}

export function rangeUri(uri, range) {
  if (!uri || !range) return uri
  const params = []
  if (range.start) params.push(`start=${range.start}`)
  if (range.end) params.push(`end=${range.end}`)
  if (!params.length) return uri
  return `${uri}${uri.includes("?") ? "&" : "?"}${params.join("&")}`
}

export function mentionToken(path) {
  const value = String(path ?? "")
  return /\s/.test(value) && !value.includes('"') ? `@"${value}"` : `@${value}`
}

export function mentionAt(text, start, path) {
  const value = String(text ?? "")
  const tokens = [...new Set([mentionToken(path), `@${path}`])]
  for (const token of tokens) {
    if (value.slice(start, start + token.length) !== token) continue
    const rest = value.slice(start + token.length)
    const closed = token.startsWith('@"')
    if (!closed && !rest.startsWith("#") && /^[\w/-]/.test(rest)) continue
    const match = rest.match(/^#(L?\d+(?:-L?\d+)?)(?![\w-])/i)
    if (!match) return { text: token, range: null }
    const range = parseLineRange(match[1])
    if (!range) return { text: token, range: null }
    return { text: `${token}#${match[1]}`, range }
  }
  return null
}

export function skillMention(text, id, from = 0) {
  const value = String(text ?? "")
  if (!id) return null
  const token = `@${id}`
  let start = value.indexOf(token, from)
  while (start !== -1) {
    const end = start + token.length
    const before = value.slice(0, start)
    const after = value.slice(end)
    if ((!before || /\s$/.test(before)) && !/^[\p{L}\p{N}_/\\.#@-]/u.test(after)) {
      return { start, end, text: token }
    }
    start = value.indexOf(token, end)
  }
  return null
}

export function pushHistory(history, text, limit = 50) {
  const value = String(text ?? "").trim()
  if (!value) return history
  return [value, ...(history || []).filter((item) => item !== value)].slice(0, limit)
}

export function snippet(message, max) {
  const text = String(message.text || "").replace(/\s+/g, " ").trim()
  if (text) return text.length > max ? `${text.slice(0, max - 1)}…` : text
  const files = message.files || []
  if (files.length) {
    return files
      .map((file) => file.name || "image")
      .join(", ")
      .slice(0, max)
  }
  return "attachment"
}

export function promptFile(file) {
  if (!file) return null
  const name = file.name || ""
  if (file.source?.type === "uri" && file.source.uri) return { uri: file.source.uri, name }
  if (file.data && file.mime) return { uri: `data:${file.mime};base64,${file.data}`, name }
  if (file.uri) return { uri: file.uri, name }
  return null
}

export function promptFiles(files) {
  return (files || []).map(promptFile).filter(Boolean)
}

export function promptPayload(message, text, availableSkills = null) {
  const payload = { text: String(text ?? "").trim() }
  const files = promptFiles(message?.files)
  if (files.length) payload.files = files
  if (message?.agents?.length) payload.agents = message.agents
  const skills = (message?.skills || []).filter(
    (skill) => !availableSkills || availableSkills.some((item) => item.id === skill.id),
  )
  if (skills.length) payload.skills = skills
  return payload
}

export function workbarState(activeCount, waiting = false) {
  if (waiting) return "waiting"
  if (Number(activeCount) > 0) return "working"
  return "idle"
}

export function thinkbarState(busy, waiting = false) {
  if (waiting) return "waiting"
  return busy ? "thinking" : "idle"
}

const SIDEBAR_MIN_WIDTH = 200
const SIDEBAR_MAX_WIDTH = 640

export function clampSidebarWidth(value) {
  const width = Number(value)
  if (!Number.isFinite(width)) return SIDEBAR_MIN_WIDTH
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(width)))
}

const boundedNumber = (value, min, max) => {
  const number = Number(value)
  if (!Number.isFinite(number)) return min
  return Math.min(max, Math.max(min, number))
}

export function offsetAt(heights, index) {
  const count = Math.min(Math.max(0, Math.round(index)), heights.length)
  let offset = 0
  for (let current = 0; current < count; current += 1) offset += heights[current]
  return offset
}

export function indexAtOffset(heights, offset) {
  const count = heights.length
  if (!count) return -1
  if (offset <= 0) return 0
  let end = 0
  for (let index = 0; index < count; index += 1) {
    end += heights[index]
    if (offset < end) return index
  }
  return count - 1
}

export function visibleRange(heights, scrollTop, viewportHeight, overscan = 6) {
  const count = heights.length
  if (!count) return { start: 0, end: 0, topHeight: 0, bottomHeight: 0 }
  const total = offsetAt(heights, count)
  const top = boundedNumber(scrollTop, 0, total)
  const height = Math.max(0, Number(viewportHeight) || 0)
  const first = indexAtOffset(heights, top)
  const last = indexAtOffset(heights, top + height)
  const start = Math.max(0, first - Math.max(0, overscan))
  const end = Math.min(count, Math.max(start, last + 1 + Math.max(0, overscan)))
  return {
    start,
    end,
    topHeight: offsetAt(heights, start),
    bottomHeight: total - offsetAt(heights, end),
  }
}

export function shouldNotify({ enabled, permission, sessionID, currentId, hidden }) {
  if (!enabled) return false
  if (permission !== "granted") return false
  return sessionID !== currentId || Boolean(hidden)
}

export function runBlockedReason(text, busy, hasFiles = false) {
  if (busy) return "The session is busy. Wait for the reply to finish."
  if (!String(text ?? "").trim() && !hasFiles) return "Type a prompt to run."
  return ""
}

export function mediaUrl(uri) {
  if (!uri) return null
  const value = String(uri)
  if (value.startsWith("media:")) {
    return "/api/experimental/media/" + encodeURIComponent(value.slice(6).trim())
  }
  if (value.startsWith("data:")) return value
  if (value.startsWith("file:")) return "/file?uri=" + encodeURIComponent(value)
  if (/^https?:\/\//.test(value)) return attr(value)
  if (value.startsWith("/")) return value
  return null
}

export function imageTag(src, caption = "") {
  if (!src) return ""
  return `<figure class="img"><img src="${src}" alt="${escapeHtml(caption || "image")}" loading="lazy" /><figcaption>${escapeHtml(
    caption || "image",
  )}</figcaption></figure>`
}

function safeLink(url) {
  const value = url.replace(/&amp;/g, "&")
  if (/^(https?:|mailto:)/i.test(value)) return url
  if (/^file:\/\/\/[^?#]+\.html?$/i.test(value)) return `/open-local?uri=${encodeURIComponent(value)}`
  if (/^file:\/\/\//i.test(value) || (/^\/(?!\/)/.test(value) && /#L\d+(?:-L?\d+)?$/i.test(value))) {
    try {
      const parsed = new URL(value, "http://localhost")
      if (parsed.protocol === "file:" && parsed.hostname) return null
      if (parsed.search || (parsed.hash && !/^#L\d+(?:-L?\d+)?$/i.test(parsed.hash))) return null
      const file = decodeURIComponent(parsed.pathname)
      return `/source?path=${encodeURIComponent(file)}${parsed.hash}`
    } catch { return null }
  }
  if (value.startsWith("/") || value.startsWith("#")) return url
  return null
}

const imagePath = /\.(avif|gif|ico|jpe?g|png|svg|webp)$/i

function safeImage(url) {
  const value = url.replace(/&amp;/g, "&")
  if (/^https?:\/\//i.test(value)) return url
  if (/^data:image\//i.test(value)) return url
  if (/^media:[0-9a-f]{64}$/i.test(value)) return mediaUrl(value)
  if (value.startsWith("file:")) return mediaUrl(value)
  if (value.startsWith("/file?") || value.startsWith("/api/") || value.startsWith("//")) return url
  if (value.startsWith("/") && imagePath.test(value)) return mediaUrl(`file://${value}`)
  if (value.startsWith("/")) return url
  return null
}

function inline(text) {
  const codes = []
  let out = escapeHtml(text)
  out = out.replace(/`([^`]+)`/g, (_, code) => {
    codes.push(code)
    return `\u0000${codes.length - 1}\u0000`
  })
  out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, url) => {
    const src = safeImage(url)
    return src ? imageTag(src, alt) : escapeHtml(alt)
  })
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
    const href = safeLink(url)
    return href ? `<a href="${href}" target="_blank" rel="noreferrer noopener">${label}</a>` : label
  })
  out = out.replace(/(^|[\s(])(file:\/\/\/[^\s<>()"']+\.html?)(?=$|[\s).,;:!?])/gi, (_, lead, url) =>
    `${lead}<a href="${safeLink(url)}" target="_blank" rel="noreferrer noopener">${url}</a>`)
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
  out = out.replace(/\u0000(\d+)\u0000/g, (_, index) => `<code>${codes[Number(index)]}</code>`)
  return out
}

const tableDelimiter = /^:?-+:?$/
const blockStart = /^(#{1,6}\s|```|>\s?|\s*[-*+]\s+|\s*\d+[.)]\s+)/

function splitTableRow(line) {
  let value = line.trim()
  if (value.startsWith("|")) value = value.slice(1)
  if (value.endsWith("|") && !value.endsWith("\\|")) value = value.slice(0, -1)
  const cells = []
  let cell = ""
  let code = false
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]
    if (char === "\\" && value[index + 1] === "|") {
      cell += "|"
      index += 1
      continue
    }
    if (char === "`") code = !code
    if (char === "|" && !code) {
      cells.push(cell.trim())
      cell = ""
      continue
    }
    cell += char
  }
  cells.push(cell.trim())
  return cells
}

function tableAlignments(cells) {
  if (!cells.length || !cells.every((cell) => tableDelimiter.test(cell))) return null
  return cells.map((cell) => {
    const left = cell.startsWith(":")
    const right = cell.endsWith(":")
    if (left && right) return "center"
    if (right) return "right"
    if (left) return "left"
    return ""
  })
}

function tableStart(lines, index) {
  const header = lines[index]
  const divider = lines[index + 1]
  if (!header?.includes("|") || !divider?.includes("|")) return null
  const cells = splitTableRow(header)
  const alignments = tableAlignments(splitTableRow(divider))
  if (!alignments || alignments.length !== cells.length) return null
  return { cells, alignments }
}

function cellTag(name, value, alignment) {
  const style = alignment ? ` style="text-align: ${alignment}"` : ""
  return `<${name}${style}>${inline(value)}</${name}>`
}

function renderTable(header, alignments, rows) {
  const head = header
    .map((cell, index) => cellTag("th", cell, alignments[index]))
    .join("")
  const body = rows
    .map((row) => {
      const cells = header.map((_, index) => cellTag("td", row[index] ?? "", alignments[index]))
      return `<tr>${cells.join("")}</tr>`
    })
    .join("")
  return `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`
}

export function markdown(source) {
  const lines = String(source ?? "").replace(/\r\n/g, "\n").split("\n")
  const out = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const fence = line.match(/^(\s*)```(.*)$/)
    if (fence) {
      const indent = fence[1].length
      const lang = fence[2].trim().split(/\s+/)[0] || "text"
      const buffer = []
      i += 1
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        const code = lines[i++]
        const leading = code.match(/^ */)[0].length
        buffer.push(code.slice(Math.min(indent, leading)))
      }
      i += 1
      out.push(
        `<div class="code"><div class="code-head"><span>${escapeHtml(
          lang,
        )}</span><button data-copy>copy</button></div><pre><code>${escapeHtml(
          buffer.join("\n"),
        )}</code></pre></div>`,
      )
      continue
    }
    if (/^\s*$/.test(line)) {
      i += 1
      continue
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/)
    if (heading) {
      const level = Math.min(heading[1].length, 4)
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`)
      i += 1
      continue
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push("<hr />")
      i += 1
      continue
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = []
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(`<li>${inline(lines[i].replace(/^\s*[-*+]\s+/, ""))}</li>`)
        i += 1
      }
      out.push(`<ul>${items.join("")}</ul>`)
      continue
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const start = Number(line.match(/^\s*(\d+)[.)]\s+/)[1])
      const items = []
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(`<li>${inline(lines[i].replace(/^\s*\d+[.)]\s+/, ""))}</li>`)
        i += 1
      }
      out.push(`<ol${start === 1 ? "" : ` start="${start}"`}>${items.join("")}</ol>`)
      continue
    }
    if (/^\s*>\s?/.test(line)) {
      const buffer = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        buffer.push(lines[i++].replace(/^\s*>\s?/, ""))
      }
      out.push(`<blockquote>${markdown(buffer.join("\n"))}</blockquote>`)
      continue
    }
    const table = tableStart(lines, i)
    if (table) {
      const rows = []
      i += 2
      while (
        i < lines.length &&
        !/^\s*$/.test(lines[i]) &&
        lines[i].includes("|") &&
        !blockStart.test(lines[i])
      ) {
        rows.push(splitTableRow(lines[i]))
        i += 1
      }
      out.push(renderTable(table.cells, table.alignments, rows))
      continue
    }
    const buffer = []
    while (
      i < lines.length &&
      !/^\s*$/.test(lines[i]) &&
      !blockStart.test(lines[i]) &&
      !tableStart(lines, i)
    ) {
      buffer.push(lines[i++])
    }
    out.push(`<p>${inline(buffer.join(" "))}</p>`)
  }
  return out.join("")
}
