// This TUI plugin adds the two status bars from the web client to the top of the
// OpenCode terminal UI. The first bar is global. The second bar follows the open
// session. Every other part of the TUI stays factory.
// The plugin moves the factory layout down by two rows. Host renderables are not
// a public API, so a later OpenCode release can change them.
import { Plugin } from "@opencode/plugin/tui"
import { BoxRenderable, RGBA, StyledText, TextRenderable, fg } from "@opentui/core"
import { BAR_ROWS, DEFAULT_STRIPE_RATIO, STRIPE_ORANGE, barStates, stripeBands } from "./bars.js"

type Renderable = {
  id?: string
  parent?: Renderable | null
  visible?: boolean
  width?: number
  height?: number
  marginTop?: number | string
  getChildren?: () => Renderable[]
}

type Color = { r: number; g: number; b: number }

type Bar = {
  box: BoxRenderable
  text: TextRenderable
  key: string
}

const DARK = {
  empty: { r: 0, g: 0, b: 0 },
  orange: { r: 255, g: 140, b: 0 },
  yellow: { r: 229, g: 192, b: 123 },
  ink: { r: 0, g: 0, b: 0 },
}

const LIGHT = {
  empty: { r: 230, g: 230, b: 230 },
  orange: { r: 180, g: 83, b: 9 },
  yellow: { r: 161, g: 98, b: 7 },
  ink: { r: 0, g: 0, b: 0 },
}

function paint(color: Color) {
  return fg(RGBA.fromInts(color.r, color.g, color.b))
}

function solidText(width: number, color: Color) {
  const chunk = paint(color)
  return new StyledText(Array.from({ length: width }, () => chunk("█")))
}

function stripeText(width: number, ratio: number, palette: typeof DARK) {
  const orange = paint(palette.orange)
  const ink = paint(palette.ink)
  return new StyledText(stripeBands(width, ratio).map((band) => (band === STRIPE_ORANGE ? orange("█") : ink("█"))))
}

function createBar(renderer: any, id: string, top: number, width: number): Bar {
  const box = new BoxRenderable(renderer, {
    id,
    position: "absolute",
    top,
    left: 0,
    width,
    height: 1,
    zIndex: 1_000_000,
    flexDirection: "row",
  })
  const text = new TextRenderable(renderer, {
    id: `${id}-text`,
    content: "",
    width: "100%",
    height: 1,
  })
  box.add(text)
  return { box, text, key: "" }
}

export default Plugin.define({
  id: "markus.opencode-web-tui",
  setup(context) {
    const renderer = context.renderer
    const root = renderer.root as unknown as Renderable
    const owned = new Set<Renderable>()
    const ratio = Math.max(1, Math.floor(Number(context.options.stripeRatio) || DEFAULT_STRIPE_RATIO))

    const globalBar = createBar(renderer, "opencode-web-workbar", 0, Math.max(1, renderer.width))
    const sessionBar = createBar(renderer, "opencode-web-thinkbar", 1, Math.max(1, renderer.width))
    for (const bar of [globalBar, sessionBar]) {
      ;(root as any).add(bar.box)
      owned.add(bar.box as unknown as Renderable)
    }

    let lastKey = ""
    let disposed = false

    const host = () => {
      const children = root.getChildren?.() ?? []
      return children.find((child) => !owned.has(child)) as any
    }

    // Keep the factory layout below the bars.
    const shift = () => {
      const target = host()
      if (!target) return
      const height = Math.max(1, renderer.height - BAR_ROWS)
      try {
        if (target.marginTop !== BAR_ROWS) target.marginTop = BAR_ROWS
        if (target.height !== height) target.height = height
      } catch {}
    }

    const restore = () => {
      const target = host()
      if (!target) return
      try {
        if (target.marginTop !== 0) target.marginTop = 0
        if (target.height !== "100%") target.height = "100%"
      } catch {}
    }

    const draw = (bar: Bar, key: string, width: number, build: () => StyledText | null) => {
      if (bar.key === key) return
      bar.key = key
      if (bar.box.width !== width) bar.box.width = width
      bar.text.content = build() ?? ""
    }

    const currentSession = () => {
      const route = context.ui.router.current()
      return route.type === "session" ? route.sessionID : undefined
    }

    const pending = (sessionID: string) => {
      const permissions = context.data.session.permission.list(sessionID) ?? []
      if (permissions.length > 0) return true
      const forms = context.data.session.form.list(sessionID, context.location) ?? []
      return forms.length > 0
    }

    const update = () => {
      if (disposed) return
      shift()
      const width = Math.max(1, renderer.width)
      const states = barStates({
        sessions: context.data.session.list(),
        currentID: currentSession(),
        statusOf: (sessionID) => context.data.session.status(sessionID),
        pendingOf: pending,
      })
      const key = `${states.global}:${states.session}:${width}:${ratio}:${context.themeMode}`
      if (key === lastKey) return
      lastKey = key

      const palette = context.themeMode === "light" ? LIGHT : DARK
      const globalColor =
        states.global === "working" ? palette.orange : states.global === "waiting" ? palette.yellow : palette.empty
      draw(globalBar, key, width, () => solidText(width, globalColor))

      if (states.session === "thinking") {
        draw(sessionBar, key, width, () => stripeText(width, ratio, palette))
      } else if (states.session === "waiting") {
        draw(sessionBar, key, width, () => solidText(width, palette.yellow))
      } else {
        draw(sessionBar, key, width, () => null)
      }
    }

    const refresh = (sessionID: string, location?: any) => {
      Promise.allSettled([
        context.data.session.permission.sync(sessionID),
        context.data.session.form.sync(sessionID, location ?? context.location),
      ]).then(update)
    }

    const cleanups = [
      context.data.on("session.status", () => update()),
      context.data.on("session.execution.started", () => update()),
      context.data.on("session.execution.succeeded", () => update()),
      context.data.on("session.execution.failed", () => update()),
      context.data.on("session.execution.interrupted", () => update()),
      context.data.on("permission.asked", (event) => {
        refresh(event.data.sessionID, event.location)
        update()
      }),
      context.data.on("permission.replied", (event) => {
        refresh(event.data.sessionID, event.location)
        update()
      }),
      context.data.on("form.created", (event) => {
        refresh(event.data.form.sessionID, event.location)
        update()
      }),
      context.data.on("form.replied", (event) => {
        refresh(event.data.form.sessionID, event.location)
        update()
      }),
      context.data.on("form.cancelled", (event) => {
        refresh(event.data.form.sessionID, event.location)
        update()
      }),
    ]

    // The factory layout can reset the shift during a render.
    const timer = setInterval(update, 500)

    const onResize = () => {
      lastKey = ""
      shift()
      update()
    }
    renderer.on("resize", onResize)

    shift()
    update()

    return () => {
      disposed = true
      for (const cleanup of cleanups) cleanup()
      clearInterval(timer)
      renderer.off("resize", onResize)
      for (const bar of [globalBar, sessionBar]) {
        try {
          ;(root as any).remove(bar.box)
          bar.box.destroyRecursively()
        } catch {}
      }
      restore()
    }
  },
})
