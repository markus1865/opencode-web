# Instructions for coding agents

OpenCode Web is a browser client for a local OpenCode server. It shows the
same sessions as the TUI and adds inline pictures. The server is plain
Node.js in `.mjs` files at the repository root. The page is plain
JavaScript with no build step and no dependencies. `compose.mjs` joins the
numbered parts in `public/js/parts/` in manifest order.

**Do not post on GitHub unless the person you work for asks you to.** Write
no issue, comment, review, or pull request on your own initiative. Where
these instructions say a plan should reach the maintainer, write the plan
for your person to post.

## Before you write code

1. Read the `docs/guide.md` section for the area you touch.
2. Read `.github/CONTRIBUTING.md` for the workflow rules.
3. Agree on a plan first for anything that is more than a bug fix. The plan
   names the files, the data flow, the settings store, and the test.
4. Find the existing mechanism before you build a new one. Extend a backend
   adapter or a page part. Do not build a second mechanism next to it.

## Rules every change keeps

1. **No new runtime dependency without a recorded decision.** The project
   runs from a clone with Node.js 22 or newer. A dev-only tool needs a
   reason in the pull request.
2. **Every setting has one named store.** Browser settings live in
   `localStorage` under `ocweb.settings` and the other `ocweb.*` keys.
   Server settings live in owner-only files: `web-access.json`,
   `source-roots.json`, and `frame-ancestor` in the web settings directory,
   and `pins.json` and `copilot.json` in the web state directory. Build
   every server path through `settings.mjs`, never by hand. A setting with
   no store is a bug.
3. **The browser never sees the upstream password or a browser password
   value.** The server holds both. Diagnostics text carries states and
   counts only: no password, token, user name, path, or session content.
   The public `/health` answer stays `{ ok: true }` with no information.
4. **Backend differences are adapters, not scattered branches.** OpenCode
   and Copilot CLI differences live in the backend code paths. New backend
   facts go into the adapter, not into page-wide conditionals.
5. **Everything new degrades, it does not break.** A missing backend hides
   its controls. A missing optional tool skips its test with a clear note.
6. **Local only means loopback.** The server binds to a loopback address.
   Never weaken the proxy authentication, the file route limits, the
   directory picker, or the Origin checks without a security discussion.
7. **Never use `pull_request_target` for untrusted code.** The workflows
   run the test suite on pull request code with read-only permissions.
8. **Comments explain why.** Comments stand on their own. Do not put issue
   numbers, pull request numbers, or chat references in comments.

## How to work

1. Run `npm test` before you open a pull request. All tests must pass.
2. Run `node scripts/check-links.mjs` after you change a document. Internal
   links and heading anchors must stay valid.
3. Start the client with `node opencodeweb-server.mjs` for a manual test.
4. Keep documents in the same commit as the change. Update `docs/guide.md`
   for every user-visible change, and the bug or feature template when the
   report flow changes.
5. Keep one concern in each pull request. Do not stack unrelated changes.
6. Say in the pull request which backend, browser, and Node.js version you
   tested. Write known gaps in the pull request body. Do not leave a
   `TODO` that nobody will find.
7. Match the code around your change: naming, comment density, and style.

## Commits

1. Use the imperative mood. Write "Fix the tab scroll", not "Fixed the tab
   scroll".
2. Keep the first line short. Explain why in the body when the reason is
   not obvious.
3. An AI commit ends with a `Co-authored-by:` trailer that names the exact
   model that generated the changes, with any variant suffix.

## Document map

1. `README.md` gives the quick start and the document index.
2. `docs/guide.md` is the user and run guide. It owns the environment
   variable list, the settings stores, the limits, and the test section.
3. `.github/CONTRIBUTING.md` owns the contribution workflow.
4. `.github/SECURITY.md` owns the private vulnerability reporting route.
