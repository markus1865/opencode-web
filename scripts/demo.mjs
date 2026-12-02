const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const SANS = "Inter, 'Segoe UI', system-ui, sans-serif"

function chartImage() {
  const bars = [
    { x: 64, height: 92, fill: "#8a5a3f" },
    { x: 176, height: 102, fill: "#8a5a3f" },
    { x: 288, height: 84, fill: "#8a5a3f" },
    { x: 400, height: 78, fill: "#8a5a3f" },
    { x: 512, height: 118, fill: "#8a5a3f" },
    { x: 624, height: 128, fill: "#8a5a3f" },
    { x: 736, height: 106, fill: "#f0a26b" },
  ]
  const labels = ["Mon 25", "Tue 26", "Wed 27", "Thu 28", "Fri 29", "Sat 30", "Sun 1"]
  const barShapes = bars
    .map((bar) => `<rect x="${bar.x}" y="${272 - bar.height}" width="72" height="${bar.height}" fill="${bar.fill}"/>`)
    .join("")
  const barLabels = labels
    .map(
      (label, index) =>
        `<text x="${64 + index * 112 + 36}" y="300" text-anchor="middle" fill="#8a8a8a" font-size="13">${label}</text>`,
    )
    .join("")
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="320" viewBox="0 0 900 320">
    <rect width="900" height="320" fill="#101010"/>
    <text x="36" y="42" fill="#8a8a8a" font-family="${SANS}" font-size="13" letter-spacing="1.6">WEEKLY ORDERS</text>
    <text x="864" y="42" fill="#8a8a8a" font-family="${SANS}" font-size="13" text-anchor="end">Nov 25 – Dec 1</text>
    <text x="36" y="108" fill="#f2f2f2" font-family="${SANS}" font-size="56" font-weight="600">1,284</text>
    <text x="240" y="108" fill="#8a8a8a" font-family="${SANS}" font-size="18">orders</text>
    <text x="36" y="138" fill="#7fb98a" font-family="${SANS}" font-size="14">+12.4% vs last week</text>
    <text x="36" y="176" fill="#6a6a6a" font-family="${SANS}" font-size="12">avg 183</text>
    <line x1="36" y1="190" x2="864" y2="190" stroke="#2f2f2f" stroke-dasharray="4 6"/>
    ${barShapes}
    ${barLabels}
  </svg>`
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`
}

function tool(id, name, input, seconds, text) {
  const ran = 11_000
  return {
    type: "tool",
    id,
    name,
    state: {
      status: "completed",
      input,
      content: [{ type: "text", text }],
    },
    time: { ran, completed: ran + seconds * 1000 },
  }
}

function session({ id, title, directory, busy, updated, created, parentID, cost = 0 }) {
  const entry = {
    id,
    projectID: "prj_demo",
    model: { providerID: "anthropic", id: "claude-sonnet-4-5", variant: "high" },
    cost,
    tokens: {
      input: 30_200,
      output: 1_800,
      reasoning: 700,
      cache: { read: 13_200, write: 900 },
    },
    outcome: "succeeded",
    time: { created: created ?? busy - 2 * HOUR, updated, busy, idle: updated },
    title,
    location: { directory },
  }
  if (parentID) entry.parentID = parentID
  return entry
}

export function createDemo(now = Date.now()) {
  const roastery = "/home/dev/projects/roastery"
  const checkout = "/home/dev/projects/checkout-service"
  const atlas = "/home/dev/projects/atlas-web"
  const imageLab = "/home/dev/projects/image-lab"

  const sessions = [
    session({
      id: "ses_demo_orders",
      title: "Weekly orders chart",
      directory: roastery,
      busy: now - 3 * MINUTE,
      updated: now - 18_000,
      created: now - 2 * HOUR,
      cost: 0.42,
    }),
    session({
      id: "ses_demo_flaky",
      title: "Fix flaky checkout test",
      directory: roastery,
      busy: now - 34 * MINUTE,
      updated: now - 30 * MINUTE,
    }),
    session({
      id: "ses_demo_rate",
      title: "Rate limit the public API",
      directory: checkout,
      busy: now - 60 * MINUTE,
      updated: now - 50 * MINUTE,
      cost: 0.18,
    }),
    session({
      id: "ses_demo_rate_review",
      parentID: "ses_demo_rate",
      title: "security review",
      directory: checkout,
      busy: now - 52 * MINUTE,
      updated: now - 45 * MINUTE,
    }),
    session({
      id: "ses_demo_rate_retry",
      parentID: "ses_demo_rate",
      title: "retry budget",
      directory: checkout,
      busy: now - 40 * MINUTE,
      updated: now - 35 * MINUTE,
    }),
    session({
      id: "ses_demo_pnpm",
      title: "Migrate to pnpm workspaces",
      directory: atlas,
      busy: now - 3 * HOUR,
      updated: now - 150 * MINUTE,
    }),
    session({
      id: "ses_demo_dark",
      title: "Add dark mode tokens",
      directory: atlas,
      busy: now - DAY,
      updated: now - DAY + 22 * MINUTE,
    }),
    session({
      id: "ses_demo_release",
      title: "Release notes for v2.4",
      directory: checkout,
      busy: now - 2 * DAY,
      updated: now - 2 * DAY + 20 * MINUTE,
    }),
    session({
      id: "ses_demo_resize",
      title: "Set up image resizing",
      directory: imageLab,
      busy: now - 8 * DAY,
      updated: now - 8 * DAY + 12 * MINUTE,
    }),
    session({
      id: "ses_demo_bundle",
      title: "Audit bundle size",
      directory: atlas,
      busy: now - 9 * DAY,
      updated: now - 9 * DAY + 16 * MINUTE,
    }),
    session({
      id: "ses_demo_tracing",
      title: "Add request tracing",
      directory: checkout,
      busy: now - 12 * DAY,
      updated: now - 12 * DAY + 25 * MINUTE,
    }),
    session({
      id: "ses_demo_indexes",
      title: "Tune Postgres indexes",
      directory: roastery,
      busy: now - 21 * DAY,
      updated: now - 21 * DAY + 40 * MINUTE,
    }),
    session({
      id: "ses_demo_cache",
      title: "Normalize the build cache",
      directory: checkout,
      busy: now - 27 * DAY,
      updated: now - 27 * DAY + 14 * MINUTE,
    }),
    session({
      id: "ses_demo_onboarding",
      title: "Draft the onboarding guide",
      directory: atlas,
      busy: now - 34 * DAY,
      updated: now - 34 * DAY + 8 * MINUTE,
    }),
    session({
      id: "ses_demo_css",
      title: "Trim unused CSS",
      directory: imageLab,
      busy: now - 46 * DAY,
      updated: now - 46 * DAY + 19 * MINUTE,
    }),
  ]

  const model = {
    id: "claude-sonnet-4-5",
    providerID: "anthropic",
    name: "Claude Sonnet 4.5",
    type: "chat",
    enabled: true,
    limit: { context: 200_000, output: 64_000 },
    variants: ["default", "low", "medium", "high", "max"].map((id) => ({ id })),
  }

  const userCreated = now - 180_000
  const assistantCreated = now - 177_000
  const assistantDone = now - 18_000
  const user = {
    id: "msg_demo_user",
    type: "user",
    text: "Add a weekly orders chart to the dashboard. Use data/orders.csv and match the card styles.",
    time: { created: userCreated },
  }

  const assistant = {
    id: "msg_demo_assistant",
    type: "assistant",
    agent: "build",
    model: { providerID: "anthropic", id: "claude-sonnet-4-5" },
    time: {
      created: assistantCreated,
      firstToken: assistantCreated + 1_000,
      streamed: assistantDone,
      completed: assistantDone,
    },
    tokens: {
      input: 28_400,
      output: 1_800,
      reasoning: 700,
      cache: { read: 13_200, write: 900 },
    },
    finish: "stop",
    content: [
      {
        type: "reasoning",
        text: "I need to read the orders data and the revenue card. Then I will add the chart, reuse the card styles, and run the weekly orders test.",
        time: { created: assistantCreated + 1_000, completed: assistantCreated + 6_000 },
      },
      { type: "text", text: "I'll read the order data and the existing revenue card first." },
      tool(
        "tool-read-orders",
        "read",
        { filePath: "data/orders.csv" },
        0.2,
        "date,orders\n2026-11-25,168\n2026-11-26,182\n2026-11-27,174\n2026-11-28,161\n2026-11-29,215\n2026-11-30,231\n2026-12-01,153",
      ),
      tool(
        "tool-read-card",
        "read",
        { filePath: "app/components/RevenueCard.tsx" },
        0.3,
        "export function RevenueCard({ total, delta }: Props) {\n  return <Card title=\"Revenue\">...</Card>\n}",
      ),
      tool(
        "tool-write-chart",
        "write",
        { filePath: "app/components/WeeklyOrders.tsx" },
        0.5,
        "Created app/components/WeeklyOrders.tsx",
      ),
      tool(
        "tool-test-chart",
        "bash",
        { command: "npm test -- weekly-orders" },
        1.8,
        "ok 12 tests\n# pass 12\n# fail 0",
      ),
      {
        type: "text",
        text: `The chart is in place. \`WeeklyOrders\` uses the same card surface and text colors as \`RevenueCard\`.

1. Bars scale to the highest day in the range.
2. The total and the week-over-week delta sit above the plot.
3. Days with no orders render as empty days, not gaps.

![Weekly orders card](${chartImage()})`,
      },
    ],
  }

  return {
    model,
    sessions,
    skills: [
      {
        id: "release-checklist",
        name: "Release checklist",
        description: "Prepare and verify a production release",
        autoinvoke: false,
        path: `${roastery}/.opencode/skills/release-checklist/SKILL.md`,
      },
      {
        id: "release-notes",
        name: "Release notes",
        description: "Draft clear customer-facing release notes",
        path: `${roastery}/.opencode/skills/release-notes/SKILL.md`,
      },
      {
        id: "test-plan",
        name: "Test plan",
        description: "Plan focused tests for a change",
        path: `${roastery}/.opencode/skills/test-plan/SKILL.md`,
      },
    ],
    files: [
      { type: "file", path: "docs/release-checklist.md" },
      { type: "file", path: "data/release-metrics.csv" },
      { type: "file", path: "README.md" },
    ],
    messages: { ses_demo_orders: [assistant, user] },
    limits: {
      go: {
        rolling: { percent: 23, resetsAt: now + 2 * HOUR },
        weekly: { percent: 41, resetsAt: now + 3 * DAY },
        monthly: { percent: 12, resetsAt: now + 18 * DAY },
      },
    },
  }
}
