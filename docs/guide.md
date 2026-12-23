# OpenCode Web guide

[Back to the project overview](../README.md)

## Run

1. Start the client. Use Node.js 22 or newer:

   ```sh
   cd ~/src/opencode-web
   node opencodeweb-server.mjs
   ```

2. While setup is pending, each server start prints a one-time login link.
   Open that link in a browser. The token stays in the URL fragment and does
   not reach the server in the page request. The login page sends it to the
   local server in a same-origin POST request and removes it from the address.
   The link expires after 10 minutes and works once. It sets an HttpOnly,
   SameSite=Strict session cookie that lasts 30 days. Each browser profile
   needs its own link click once. The link opens **Settings → Access**.
3. Choose a user name and a new password, enter the password twice, and choose
   whether to require browser login. Both password entries must match. A
   browser password is strongly advised: it protects this app from other local
   users. If you choose **Skip password for now**, setup stays pending, the
   Access settings keep a warning, and each server start prints a new login
   link. A new browser then also needs a new link. Without a password, browser
   login cannot be turned off.
4. Use **Settings → Access** to change the login mode, user name, or password.
   After a password is set, enter your current password to save, even when
   login is off. Enter a new password twice. Both entries must match. Leave the
   new password field empty to keep it. A new password may be any non-empty
   single line of UTF-8 text up to 4096 bytes; no character classes are
   required. Choose a long, unique password. Changes apply immediately and
   close existing web connections. A password change ends all browser logins
   except the initial setup login. **Sign out** removes the current browser
   login. Reload and sign in again if required.

The owner-only `~/.config/opencode-web/web-access.json` stores the user name,
login mode, a salted scrypt hash when a password is set, and hashes of the
active browser logins and the current one-time login token. It does not store
raw browser login tokens, one-time login tokens, or passwords. Expired entries
are removed. An existing saved plaintext password is migrated without changing
it. The obsolete setup code and initial password files are removed. If you
forget the password or suspect it leaked, stop OpenCode Web, delete **only**
`web-access.json`, then start it again. This forces login on, prints a fresh
one-time login link, and prompts for setup. It does not delete chat sessions in
the upstream OpenCode server or change the upstream OpenCode password. Do not share the one-time login link
or put passwords in URLs, scripts, or chat messages.

With login enabled, the browser password protects the app, its API and event
stream, and the local file routes. Only `GET /health` is public and it returns
no session or upstream information. **With login disabled, other users on
the same host can read sessions, use the API, and view approved source files.**
By default, the app cannot be embedded. To allow one local parent page to
embed it, write its origin (for example `http://127.0.0.1:8080`) in the
owner-only file `~/.config/opencode-web/frame-ancestor` (mode `600`) and
restart OpenCode Web. Use one HTTP loopback origin with a non-default port,
no path, and the same host name as OpenCode Web for browser login.
Only the app home page and its login challenge can be framed. This trusts the
service on that local origin; it does not change API access. The browser may
ask you to sign in separately inside the frame. If it blocks that prompt, open
OpenCode Web in a separate tab. Remove the file and restart OpenCode Web to
disable framing again.
This is a local HTTP service, not a public endpoint.
If the service is not running, do not enter the password into another service
that appears on the same address. This login does not lock the desktop or make
files published elsewhere private.

The separate upstream password comes from `~/.config/opencode/service.json`.
The web server sends it only to the OpenCode server. The browser never sees
it. Set the variables below to change the default behavior:

1. `OPENCODE_URL` is the OpenCode server URL. The default is `http://127.0.0.1:49374`.
2. `OPENCODE_PASSWORD` replaces the password from the service file.
3. `OPENCODE_SERVICE_FILE` is the full path of the service file. It wins over `XDG_CONFIG_HOME`.
4. `XDG_CONFIG_HOME` is the config directory. The server reads the password from
   `$XDG_CONFIG_HOME/opencode/service.json`. The default is `~/.config`.
5. `OPENCODE_WEB_PORT` is the local port. The default is `5173`.
6. `OPENCODE_WEB_HOST` is the loopback listen address: `127.0.0.1` (default), `::1`, or `localhost`.
7. `XDG_STATE_HOME` sets the state directory for shared pinned sessions. The default is `~/.local/state`.
8. `OPENCODE_WEB_CONFIG_DIR` sets the web settings directory that holds
   `web-access.json`, `source-roots.json`, and `frame-ancestor`. The default
   is `~/.config/opencode-web`.
9. `OPENCODE_WEB_STATE_DIR` sets the web state directory that holds
   `pins.json` and `copilot.json`. The default is
   `$XDG_STATE_HOME/opencode-web`.

If an opencode web server already serves the port, the command prints the
address and exits. If another program uses the port, the command prints an
error and exits. Set `OPENCODE_WEB_PORT` to use a free port.

## Local source viewer

The source viewer opens working-tree files with line numbers. It is disabled
until you explicitly approve directories in Settings or when starting the server:

```sh
OPENCODE_WEB_SOURCE_ROOTS="$HOME/src/my-project:/localworkspaces/$USER/ws-dev" node opencodeweb-server.mjs
```

Use the platform path separator (`:` on Linux) between absolute directories.
Settings → Access → Source viewer directories lets you add or remove directories. Saving requires
the current web password, even when login is off. Changes apply immediately,
with no server restart. An approved directory includes all its subdirectories.
The saved list is stored in the owner-only file
`~/.config/opencode-web/source-roots.json` and takes precedence over
`OPENCODE_WEB_SOURCE_ROOTS`; the environment variable supplies the initial list
only when there is no saved list. Removing all directories disables the viewer.
Approving a directory expands access to its files. Review each directory before
you add it, especially if browser login is off.
Saved directories whose targets change or become unavailable are disabled
until fixed; the list remains editable in Settings. Concurrent edits from
another tab are rejected; reload the settings before saving again. To approve a
changed target, remove the directory and save, then add it and save again.
Only Linux is currently supported. The viewer reads Git-tracked UTF-8 files of
at most 1 MiB. It shows local edits, not just committed content. It does not
follow symlinks or serve `.git` internals. To also allow untracked files and
files in a directory that is not a Git repository, list that directory under
**Also allow untracked and non-Git files in** in Settings, or set
`OPENCODE_WEB_SOURCE_UNTRACKED=1` when starting the server to allow them in
every approved directory. Each directory in the settings list must be inside an
approved directory; its subdirectories are included. This allows untracked
files in those directories, including any secrets they contain; tracked files
can also contain secrets. A file outside Git is rejected with HTTP 403 and a
clear message when its directory does not allow untracked files.

Use the same login as OpenCode Web. On `127.0.0.1` the browser sends the same
session cookie; with only a browser password it may prompt again because the
viewer runs on a separate port (5174 by default; change it with
`OPENCODE_WEB_SOURCE_PORT`). The viewer has no app API
or user-provided active content. It accepts loopback requests with local Host
values only and rejects cross-origin file requests. Files are sent as inert
text data, not executable HTML.
Files with more than 20,000 lines are rejected. Markdown `file:///` source
links and absolute source links with `#L<number>` open the viewer. Line ranges
such as `#L20-L45` are supported. Local HTML links under an approved workspace
open as source; HTML links under the report directory outside approved
workspaces keep the existing sandboxed report view.

The viewer follows the same login setting as the main app. When login is off,
the viewer does not prompt, but its file restrictions still apply. These
restrictions do not apply to other routes or to the OpenCode
backend. The viewer binds to `127.0.0.1` on the server host; a remote
browser needs a separate secure port forward for the viewer.

## Copilot CLI backend

The server can run `copilot --acp` (the Agent Client Protocol mode of the
GitHub Copilot CLI) next to the OpenCode proxy. It needs no extra package. The
`copilot` command must be on the `PATH` and logged in (`copilot login`). The
backend starts on the first request and stops with the server. When the command
is missing, the page hides every Copilot control and works as before. When the
OpenCode server does not answer, the page hides the backend choice and puts new
sessions in Copilot.

1. `OPENCODE_WEB_COPILOT=off` turns the Copilot backend off.
2. `COPILOT_BIN` is the path of the `copilot` command. The default is `copilot`.

How it works in the page:

1. The sidebar has a backend switch, and the composer has a backend pill with a
   menu. Both choose the backend of the next new session. They appear only when
   both backends can run. With one backend, the page hides the choice. Opening a
   session moves the choice to the backend of that session. The choice persists
   in this browser.
2. Each session row shows an `oc` or `cc` label when both backends run. `oc` is
   OpenCode and `cc` is Copilot CLI. One list holds the sessions of both
   backends, sorted by the last prompt. The footer shows the Copilot connection.
3. Copilot sessions come from the Copilot CLI's own session store, so sessions
   that you started in the terminal also show up, and sessions from the page
   show up in the terminal. Their IDs start with `cop_`. Rename and archive
   state is kept in `$XDG_STATE_HOME/opencode-web/copilot.json`. Delete removes
   the session folder under `~/.copilot/session-state` (or `$COPILOT_HOME`)
   and also hides the session in the page if Copilot's index still lists it.
4. The `allow` pill, left of the away pill, appears for Copilot sessions and
   decides which Copilot permission requests the server answers itself.
   `ask` (the default) asks for everything. `reads` allows reading, searching
   and thinking. `edits` also allows edits and moves. `all` allows every tool
   call, including shell commands. Auto-approval always picks "allow once",
   so Copilot stores no lasting rule. Shell, delete and web requests ask
   until you pick `all`. The mode applies to every Copilot session, including
   running ones, and is kept in `copilot.json`, so new sessions and other
   browsers use it too. Press Alt+G to open the picker or Alt+Shift+G to
   cycle modes. Choosing a mode focuses the prompt.
5. The model picker lists only the models of the open session's backend. A
   Copilot session shows the Copilot models. A model switch applies to the
   open session.
6. Tool calls, reasoning, replies, permission requests, stop, attachments, and
   the context meter work. A permission request appears in the conversation like
   an OpenCode request. Allow once, always, and reject map to the options of the
   Copilot CLI.
7. A slow Copilot start does not delay OpenCode. The page shows the OpenCode
   sessions at once and adds the Copilot sessions when they arrive. An OpenCode
   outage does not hide the Copilot sessions.

Copilot sessions do not support these OpenCode features. The page hides the
controls or answers with a clear message:

1. Agents, reasoning effort, `/` commands, `@` skills, and MCP status.
2. Edit and fork of a prompt, undo, fork and compact of a session.
3. Queueing a prompt while the session works. Wait for the reply, or stop it.
4. The OpenCode Go usage limits, and the session cost.
5. Workspace moves and worktrees.
6. The changes view shows no files.

## Configure

Each setting lives in one store. The server builds every server path
through `settings.mjs`:

1. Browser settings and browser state live in `localStorage` in this
   browser, under `ocweb.settings` and the other `ocweb.*` keys.
2. Access settings, approved source directories, and the frame ancestor
   value live in owner-only files in the web settings directory.
3. Shared pinned sessions and Copilot session state live in owner-only
   files in the web state directory.
4. The upstream password comes from the OpenCode service file. The browser
   never sees it.

`public/config.js` holds the client defaults. Change a value in that file to
change the browser behavior:

1. `workbarHeight` is the overall bar height in pixels. The default is 18.
2. `thinkbarHeight` is the current session bar height in pixels. The default is 18.
3. `stripeRatio` is the stripe width in multiples of the thinking bar height. The default is 3.
4. `recentSessions` is the recent sessions list length. The default is 20.
   `sessionPageSize` is the number of sessions to load at a time for each of the
   active and archived lists. The default is 300. The settings panel calls it
   session load size and accepts values from 1 to 1000. The value also limits
   the server-side session search results.
5. `recentDirectories` is the recent directory limit.
6. `historyLimit` is the prompt history size.
7. `maxAttachmentBytes` is the attachment size limit.
8. `maxTabs` is the max amount of tabs. The default is 1. The settings panel
   calls it max amount of tabs.
9. `maxClosedTabs` is the closed-tab history size. The settings panel calls it closed-tab history.
10. `theme` is the colour theme. The default is `dark`. The other value is `light`.
11. `desktopNotifications` turns the desktop notifications on or off. The default
    is `true`. The settings panel calls it desktop notifications.
12. `sidebarWidth` is the sidebar width in pixels. The default is 272. The drag
    handle keeps the width between 200 and 640.
13. `sidebarVisible` shows or hides the sidebar. The default is `true`.

You can also change the values in one browser. Click the gear button next to
the composer to open the settings panel. The save button writes your values to
the browser storage key `ocweb.settings` and reloads the page. The reset button
removes the stored values and reloads the page, so the defaults from
`public/config.js` apply again. The mouse wheel changes a number field while the
pointer is over it.

The OpenCode and Copilot CLI pages contain their backend enable switches. The
Copilot CLI page also sets the default allow mode. It is the same server-wide
setting as the allow pill and applies to running sessions too. It is stored on
the server, not in the browser, and reset does not change it. Other server
settings remain the environment variables above.

Select **Copy diagnostics** on the Access settings page to collect one
plain-text block for a bug report. The block holds the web client version
with its short git commit, the Node.js version, backend states, and
on-or-off setting states. A dirty working tree adds `.dirty` to the
commit. The block contains no password, token, user name, path, or session
content. The sidebar shows the upstream version and the web client version
in the same form.

![client settings](settings.png)

The client has a dark theme and a light theme:

![light theme](light.png)

## Test

1. Run `npm test`. Node.js 22 or newer is enough. The tests need no dependencies.
2. The tests cover the static server, the API proxy, the file route, the directory picker route, the composed page and app, and the browser helpers.
3. They also cover prompt edit and undo, send and queue, timeline rendering, forms and permissions, the browser store, the session list, settings, the palette, the sidebar, diff, MCP, workspace moves, the model reload, the connect panel, and the DOM contract.
4. They cover the terminal UI bar state and the hazard stripe pattern.
   The Copilot backend tests run against a fake ACP agent in `test/fixtures`, so they need no Copilot login.
5. The browser smoke test uses headless Chromium. It skips when Chrome is not found. Set `CHROME_BIN` to the browser path when the script cannot find it.
6. Run `node scripts/check-links.mjs` after a document change. The checker
   validates every internal link and heading anchor in the Markdown files.
   Text-only changes skip the `test` workflow in CI and run this gate.

## Contribute

1. Read [CONTRIBUTING.md](../.github/CONTRIBUTING.md).
2. Open a pull request against `main`. The `test` check must pass.
3. The repository owner can push directly to `main`.
4. Report a security problem in private. Read [SECURITY.md](../.github/SECURITY.md).

## Screenshot

1. Run `npm run screenshot`.
2. The script uses fictional data and writes `docs/screenshot.png`, `docs/settings.png`, `docs/connect.png`, `docs/light.png`, and `docs/mentions.png`.
3. It needs Chromium. Set `CHROME_BIN` to the browser path when the script cannot find it.

## What it does

1. It lists sessions, including subagent sessions, and sorts them by the last prompt. You can collapse a subagent group. An archived parent stays with its active subagents, even when the parent is outside the archived list. The sidebar shows the 20 most recent sessions. The other sessions go under one expandable older group. The active and archived lists each load 300 sessions by default. Change the session load size in settings, or open either group and select load more. A plus sign after a group count means more sessions may be available; the count covers loaded sessions, not the total. The older count covers root sessions, while the archived count includes loaded subagents. The search result limit is the session load size; refine the search if it has too many results. Press Alt+L to focus the session list. Use Up and Down to move through the sessions, and press Enter to open the focused session. Opening a session leaves the session list at its current scroll position. Hold Ctrl or Cmd and click a session to select it. Hold Shift and click a session to select the range from the last selected session. The selection bar shows the count and the archive and delete actions. In the session search, press Down to move to the first result and Up to go back to the search box. The search includes archived sessions. A matching archived row shows an archived label and the restore button. Pin a session with the pin button on its row or from the session menu. A pinned session stays above the recent sessions, also during a search. Press Alt+Shift+I to pin or unpin the current session.

   Pins are shared by browsers using the same web server. Refresh another browser
   to see changes. Existing browser-local pins are imported the first time each
   browser connects. Shared pins are saved in `$XDG_STATE_HOME/opencode-web/pins.json`
   (or `~/.local/state/opencode-web/pins.json` by default).
2. It streams text, reasoning, and tool output with server events. It renders tables in the reply. The line below a reply shows the agent, the model, the duration, the token rate, the input, output, and cache-hit token counts, and the completion time. The counts cover the whole turn.
3. It renders tool output as text and as an image. A tool image stays visible when the tool output is closed.
4. It shows user attachments, generated images, and markdown images. An absolute image path, such as `/tmp/shot.png`, loads through the local file route. The chat follows new content and images while you are near the bottom. Scroll up to read older content without following.
5. It answers permission requests and questions in the conversation. The request stays at the end of the conversation. You can switch sessions, scroll, and answer it later. Away modes only add prompt guidance; they do not answer forms or change OpenCode permissions.
6. It sends prompts, files, and interrupts. A new session focuses the prompt. Press Alt+P to focus it again.
7. It runs `/` commands and attaches `@` files and `@` skills. Type `@` to search files and skills in the active session's working directory; use arrow keys and Enter or Tab to select. Skills show their exact `@skill-id` and display name, and selection attaches that ID to the prompt. Discovery comes from OpenCode, including `.opencode/skills`, `.claude/skills`, `.agents/skills`, ancestor directories, and configured sources. Add a file line range with `@file#20-45`.
8. It shows a searchable skill picker and a searchable keyboard shortcut list.
9. It sends blocking tools to the background.
10. It has a jump rail on the left to move between your prompts. Press Alt+Up or Alt+Down when the chat does not have focus. The first press only moves focus to the chat area. It does not change the scroll position. Standard browser scroll keys then work in the chat area. Press Alt+Up or Alt+Down again to jump to the previous or the next prompt. At the first loaded prompt, Alt+Up loads the older messages, so the jump continues past the loaded page. Press Alt+Down at the newest prompt to move to the end of the chat. Press Alt+Down again at the end of the chat to move focus to the prompt. Press Alt+Up at the end of the chat to jump to the newest prompt.
11. It shows the used context and the context window of the model in the status row, before the OpenCode Go usage.
12. It lets you edit an old prompt. Run resets the session to that point, keeps your files, and sends the edited prompt.
13. It lets you pick a model with Alt+M or with `/models`. `/model` does the same. The list refreshes when the server reports a model or config change. Run `/reload` to read the config and the model list again when the list is stale. It lets you pick an agent from the agent pill or with Alt+A; the picker discovers visible agents for the active session's working directory. Pick reasoning effort from its pill or with Alt+E when the model supports it. These shortcuts open the picker without changing the current choice. If the browser intercepts Alt+E for its Edit menu, try Alt+Shift+E, click the effort pill, or run `/effort`. A model without effort variants shows an explanation instead of an empty picker. Use Up/Down or Home/End to move, Enter to select, and Escape to close and return focus to the prompt. Escape also returns focus to the prompt from the backend, away-mode, permission, directory, skill, and stash pickers and the command palette.
14. It shows the files the session changed. Click `changes` or press Alt+D. Click `related changes` to see recorded edits outside the current session directory, including edits by its subagents but not forked sessions. The view reads completed edit and write tool records, follows session and message pages, and shows each recorded patch or before-and-after text when available. It does not scan files or detect shell edits. Paths are compared lexically, so symbolic links can affect whether a file is considered outside. If records or paths cannot be loaded, the view reports an incomplete result.
15. It shows the current todo list above the composer while items are open.
16. It forks a session from the session menu, or from a prompt with `fork`. A prompt fork copies the history before that prompt and puts the prompt in the composer.
17. It compacts a session from the session menu or with `/compact`.
18. It shows the session cost in the status row.
19. It shows the MCP server status at the bottom of the sidebar.
20. It queues a prompt while a run is active. Press Ctrl+Enter or click `queue`. The queue panel edits the text, changes the delivery, and cancels queued prompts.
21. It undoes the last prompt and restores the files. Run `/undo` or press Alt+U. Run `/redo` or press Alt+Shift+U to cancel a staged undo.
22. It keeps session tabs. The max amount of tabs is configurable. The default is one tab, so a second session replaces the tab. A lone tab spans the full width. Press Alt+1 to Alt+9 to switch tabs; these keys stay free for the browser when only one tab is allowed. Press Ctrl+W or Alt+W to close the current tab. Most browsers keep Ctrl+W for their own tabs, so Alt+W is the safe key. Scroll the tab bar with the mouse wheel over it. A faded edge shows that more tabs are out of view. Pin a session from the session menu. A session that finishes in the background gets an unread mark.
23. It recalls the prompt history with Up and Down. It stashes prompts with `/stash`, `/stash pop`, and `/stash list`, or with Alt+Shift+S.
24. It answers a side question with `/btw`. The answer does not enter the conversation.
25. It shows the Git branch above the status line and the review base in the changes view. Click the directory or press Alt+Shift+O to open its menu, which has a browse button for the OS directory picker, lists worktrees, and creates or removes them.
26. The top bar turns orange while any session works. A second bar shows large vertical orange and black zebra stripes while the open session thinks, then goes blank. One stripe is as high as the bar. Its width is the bar height times the `stripeRatio` value. The default ratio is 3, so each band is three times as wide as the bar is high. Both bars turn solid yellow while a session waits for an answer, and the session row and its tab turn yellow. The heights of both bars and the stripe ratio are configurable. The gear button opens the client settings.
27. It shows a desktop notification when a background session finishes, and when a background session asks for permission. Click the notification to open that session. Notifications and queued-prompt delivery in another session do not move the open chat. Message refreshes keep your reading position when you have scrolled up. A session that you look at does not raise a notification. A hidden page still notifies for the open session. The setting name is `desktopNotifications`, and the settings panel calls it desktop notifications. The browser asks for permission when you save the setting with the toggle on. The client cannot notify when the browser permission is not granted.
28. It opens a command palette on Alt+Shift+P. Ctrl+K also opens it, but Firefox keeps Ctrl+K for its own search bar, so use Alt+Shift+P there. One search box finds sessions, commands, files, and skills in one list. Arrow keys move the selection. Enter runs the row. Escape closes the palette.
29. It has a dark theme and a light theme. Choose the theme in the settings panel. The choice stays in the browser and applies before the first paint, so the page does not flash.
30. It resizes the sidebar on a wide screen. Drag the left edge of the sidebar to set the width. Double-click the edge to use the default width. Press Alt+B or click the ≡ button next to the settings button to show or hide the sidebar. On a narrow screen the same actions open and close the overlay below the tab bar. The browser keeps the width and the visible state.
31. It archives a session and its subagents from the session menu, the archive button on a session row, or with Alt+Shift+A, and lists them in a separate expandable archived group. Archiving closes the tab of each archived session. When the current session is archived, it opens another active top-level session, preferring an open parent tab and otherwise the most recent parent. Its subagents stay collapsed; search results can still show them. If no active parent is loaded, it clears the current session. Restore an archived session from its menu or from the restore button on its row; the session and its archived subagents return. Active subagents of an archived parent stay under that parent in the archived group. The older group has an archive-loaded action that archives its loaded sessions and their loaded subagent sessions. Load more first to include older sessions outside the list. Archive-loaded also closes the tabs of the archived sessions. Select several sessions in the pinned, recent, older, or archived groups. The selection bar archives them together or deletes them together. Archive-selected also archives their subagents. Delete-selected opens one dialog and removes the selected sessions and their subagents. A delete removes the session and its subagents, so no orphan rows remain. The delete and archive-loaded dialogs select cancel first; use the arrow keys to move the selection between the buttons.
32. It connects to an integration from the `/connect` command. The panel lists the integrations. It saves an API key. It opens an OAuth link and shows the code or redirect URL to paste. It runs an external login. It shows the output of a login command. It polls the attempt until the server ends it. The panel lists the connected accounts. You can activate, rename, or remove an account. The provider and model lists refresh after a connection. `/connect <name>` opens one integration.

The `/connect` panel:

![connect panel](connect.png)

The away-mode selector sits next to the agent selector. Off sends the prompt unchanged. Safe and risky add different guidance to each prompt; the mode persists in this browser. They do not grant permissions or answer OpenCode forms, so the session can still wait for you. Press Alt+Y to open the picker or Alt+Shift+Y to cycle modes. Use Up/Down, Home/End, Enter, and Escape in the picker.

The `@` menu lists matching skills and files:

![skill and file mentions](mentions.png)

Click a tool line to open or close its output. Click an image to zoom. Paste a
file into the composer to attach it, or click +.

## Terminal UI

`tui/` holds an optional OpenCode TUI plugin. The plugin adds the two status
bars from the web client to the top of the terminal UI. Every other TUI
behavior stays factory.

1. It adds a global bar. The bar is solid orange while any session works, and
   solid yellow while any session waits for an answer.
2. It adds a session bar. The bar shows orange and black hazard stripes while
   the open session works, and solid yellow while it waits.
3. It moves the factory layout down by two rows. Each bar is one row high.

Install it in `~/.config/opencode/cli.json`:

```json
{
  "plugins": ["/path/to/opencode-web/tui"]
}
```

Change the path to your clone. Restart the TUI. Read
[`tui/README.md`](../tui/README.md) for the `stripeRatio` option and the limits.

## Layout

1. `opencodeweb-server.mjs` serves the composed page and app, and proxies `/api/*`
   to the OpenCode server with Basic auth. The browser never sees the password.
   It merges the session list, the model list, the active sessions, the
   permission requests, and the event stream with the Copilot backend, and it
   sends every `/api/session/cop_*` request to that backend.
   `copilot-backend.mjs` talks ACP to `copilot --acp` and presents the sessions,
   messages, and events in the OpenCode shape, so the page needs no second
   client. Writes to Copilot routes need a same-origin request.
2. `public/index.html` is the page shell. `public/partials/` holds the page
   sections. `public/js/parts/` holds the client code. `public/js/app.parts.json`
   sets the order. `compose.mjs` joins the parts for `/app.js` and inserts the
   partials for `/`. Add a new part to the manifest and keep `15-boot.js` last.
3. `public/style.css` holds the styles. There are no dependencies.
4. `/file?uri=file:...` serves local images and sandboxed HTML reports from
   the configured report directory.
5. `tui/` holds the optional terminal UI plugin. It adds the two status bars and
   leaves the rest of the factory TUI unchanged.

## Limits

1. The client loads the newest messages of a session first, in pages of 200. It loads older pages without a click when you scroll near the top. The list keeps only the visible rows and a small row reserve in the DOM, so a long session stays fast. It reuses each visible row while you scroll, so an image does not load again when the row range changes.
2. The OS directory picker needs a desktop session on the server machine. Type the path when it is not available.
3. The media routes are experimental OpenCode routes. They can change.
4. An OAuth login sends the callback to the OpenCode server. When the browser cannot reach that server, paste the redirect URL in the connect panel.
5. The connect panel sends an API key to the loopback web server. The web server does not use TLS and cannot listen on a public interface.
6. The connect panel uses the OpenCode integration API. An older server can return an error.
