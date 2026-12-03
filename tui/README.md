# Terminal UI plugin

This directory holds the optional OpenCode TUI plugin. The plugin adds the two
status bars from the web client to the top of the terminal UI. Every other
behavior stays factory.

1. The global bar is solid orange while any session works. It is solid yellow
   while any session waits for an answer.
2. The session bar shows orange and black hazard stripes while the open session
   works. It is solid yellow while the open session waits, and empty when the
   session is idle.

Both bars are one row high. The plugin moves the factory layout down by two
rows.

## Install

This plugin needs OpenCode v2. The TUI plugin list lives in `cli.json`, not in
`opencode.json`.

Add the directory to `~/.config/opencode/cli.json`:

```json
{
  "plugins": ["/home/markus/src/opencode-web/tui"]
}
```

Change the path to your clone. Restart the TUI. It reads `cli.json` at start.

## Options

Set `stripeRatio` to change the width of one stripe band in cells. The default
is 3. Use the object form:

```json
{
  "plugins": [
    {
      "package": "/home/markus/src/opencode-web/tui",
      "options": { "stripeRatio": 4 }
    }
  ]
}
```

## Limits

1. The plugin moves the factory layout with renderer properties that OpenCode
   does not publish as API. A later OpenCode release can change them.
2. The TUI draws the bars with block glyphs and foreground colors. The idle and
   stripe-ink colors are black, so a terminal background that is not dark or
   light can show a different contrast.
3. The plugin reads the web client state rules from `../public/lib.js`. Keep the
   two directories together.
