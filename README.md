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

## Configure

`public/config.js` holds the client defaults. Change a value in that file to
change the browser behavior:

1. `workbarHeight` is the overall bar height in pixels. The default is 18.
2. `thinkbarHeight` is the current session bar height in pixels. The default is 18.
3. `recentSessions` is the recent session limit. The default is 20.
4. `recentDirectories` is the recent directory limit.
5. `historyLimit` is the prompt history size.
6. `maxAttachmentBytes` is the attachment size limit.
7. `maxClosedTabs` is the closed-tab history size. The settings panel calls it closed-tab history.

You can also change the values in one browser. Click the gear button next to
the composer to open the settings panel. The save button writes your values to
the browser storage key `ocweb.settings` and reloads the page. The reset button
removes the stored values and reloads the page, so the defaults from
`public/config.js` apply again.

The server settings remain the environment variables above.

![client settings](docs/settings.png)

## Test

1. Run `npm test`.
2. The tests cover the static server, the API proxy, the file route, the directory picker route, the composed page and app, and the browser helpers.

## Screenshot

1. Run `npm run screenshot`.
2. The script uses fictional data and writes `docs/screenshot.png` and `docs/settings.png`.
3. It needs Chromium. Set `CHROME_BIN` to the browser path when the script cannot find it.

## What it does

1. It lists sessions, including subagent sessions, and sorts them by the last prompt. You can collapse a subagent group. The sidebar shows the 20 most recent sessions. The other sessions go under one expandable older group. Press Alt+L to focus the session list. Use Up and Down to move through the sessions, and press Enter to open the focused session.
2. It streams text, reasoning, and tool output with server events.
3. It renders tool output as text or as an image.
4. It shows user attachments, generated images, and markdown images.
5. It answers permission requests and questions.
6. It sends prompts, files, and interrupts. Press Alt+P to focus the prompt.
7. It runs `/` commands and attaches `@` files and `@` skills. Add a line range with `@file#20-45`.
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
20. It queues a prompt while a run is active. Press Ctrl+Enter or click `queue`. The queue panel edits the text, changes the delivery, and cancels queued prompts.
21. It undoes the last prompt and restores the files. Run `/undo` or press Alt+U. Run `/redo` or press Alt+Shift+U to cancel a staged undo.
22. It keeps session tabs. Press Alt+1 to Alt+9 to switch tabs. Pin a session from the session menu. A session that finishes in the background gets an unread mark.
23. It recalls the prompt history with Up and Down. It stashes prompts with `/stash`, `/stash pop`, and `/stash list`, or with Alt+Shift+S.
24. It answers a side question with `/btw`. The answer does not enter the conversation.
25. It shows the Git branch above the status line and the review base in the changes view. The directory menu has a browse button for the OS directory picker, lists worktrees, and creates or removes them.
26. The top bar turns orange while any session works. A second bar shows a static orange and black checkerboard while the open session thinks, then goes blank. The heights of both bars are configurable. The gear button opens the client settings.

Click a tool line to open or close its output. Click an image to zoom. Paste a
file into the composer to attach it, or click +.

## Layout

1. `server.mjs` serves the composed page and app and proxies `/api/*` to the
   OpenCode server with Basic auth. The browser never sees the password.
2. `public/index.html` is the page shell. `public/partials/` holds the page
   sections. `public/js/parts/` holds the client code. `public/js/app.parts.json`
   sets the order. `compose.mjs` joins the parts for `/app.js` and inserts the
   partials for `/`. Add a new part to the manifest and keep `15-boot.js` last.
3. `public/style.css` holds the styles. There are no dependencies.
4. `/file?uri=file:...` serves local image files for tool output. It accepts
   images only.

## Limits

1. The client loads the newest 200 messages of a session. Click `load older messages` at the top to load 200 more.
2. The OS directory picker needs a desktop session on the server machine. Type the path when it is not available.
3. The media routes are experimental OpenCode routes. They can change.
