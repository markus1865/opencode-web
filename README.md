# opencode-web

A small browser client for a local OpenCode server. It looks like the terminal
UI, and it shows pictures inline.

![opencode-web](docs/screenshot.png)

The screenshot uses fictional data.

The repository is `markus1865/opencode-web` on GitHub. Clone it with
`gh repo clone markus1865/opencode-web ~/src/opencode-web`.

## Run

1. Start the client. Use Node.js 22 or newer:

   ```sh
   cd ~/src/opencode-web
   node server.mjs
   ```

2. Open `http://127.0.0.1:5173` in a browser.

The server reads the password from `~/.config/opencode/service.json`. It sends
the password only to the OpenCode server. The browser never sees it. Set the
variables below to change the default behavior:

1. `OPENCODE_URL` is the OpenCode server URL. The default is `http://127.0.0.1:49374`.
2. `OPENCODE_PASSWORD` replaces the password from the service file.
3. `OPENCODE_SERVICE_FILE` is the full path of the service file. It wins over `XDG_CONFIG_HOME`.
4. `XDG_CONFIG_HOME` is the config directory. The server reads the password from
   `$XDG_CONFIG_HOME/opencode/service.json`. The default is `~/.config`.
5. `OPENCODE_WEB_PORT` is the local port. The default is `5173`.
6. `OPENCODE_WEB_HOST` is the listen address. The default is `127.0.0.1`.

## Test

1. Run `npm test`.
2. The tests cover the static server, the API proxy, the file route, and the browser helpers.

## Screenshot

1. Run `npm run screenshot`.
2. The script uses fictional data and writes `docs/screenshot.png`.
3. It needs Chromium. Set `CHROME_BIN` to the browser path when the script cannot find it.

## What it does

1. It lists sessions, including subagent sessions, and sorts them by the last prompt. You can collapse a subagent group. Sessions older than 7 days go under an expandable older group.
2. It streams text, reasoning, and tool output with server events.
3. It renders tool output as text or as an image.
4. It shows user attachments, generated images, and markdown images.
5. It answers permission requests and questions.
6. It sends prompts, images, and interrupts.
7. It runs `/` commands and attaches `@` files and `@` skills.
8. It shows a searchable skill picker and a searchable keyboard shortcut list.
9. It sends blocking tools to the background.
10. It has a jump rail on the left to move between your prompts.
11. It shows the used context and the context window of the model in the status row, before the OpenCode Go usage.
12. It lets you edit an old prompt. Run resets the session to that point, keeps your files, and sends the edited prompt.
13. It lets you pick the agent from the agent pill. Alt+A cycles the agents.
14. It shows the files the session changed. Click `changes` or press Alt+D.
15. It shows the current todo list above the composer while items are open.
16. It forks a session from the session menu, or from a prompt with `fork`. A prompt fork copies the history before that prompt and puts the prompt in the composer.
17. It compacts a session from the session menu or with `/compact`.
18. It shows the session cost in the status row.
19. It shows the MCP server status at the bottom of the sidebar.

Click a tool line to open or close its output. Click an image to zoom. Paste an
image into the composer to attach it.

## Layout

1. `server.mjs` serves the static page and proxies `/api/*` to the OpenCode
   server with Basic auth. The browser never sees the password.
2. `public/` holds the page, the styles, and the client code. There are no
   dependencies.
3. `/file?uri=file:...` serves local image files for tool output. It accepts
   images only.

## Limits

1. The client loads the newest 200 messages of a session. Click `load older messages` at the top to load 200 more.
2. The media routes are experimental OpenCode routes. They can change.
