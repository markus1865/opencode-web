# Contributing

Thank you for your help.

## Before you start

1. Open an issue for a large change. This lets us agree on the design first.
2. Point a coding agent at `AGENTS.md` in the repository root before it starts.
3. Keep each change small. One change does one thing.
4. Use the same style as the code around your change.
5. Write a test for new behavior.

## Workflow

1. Fork the repository.
2. Create a branch with a short name, for example `fix-tab-scroll`.
3. Make your change.
4. Run `npm test`. All tests must pass.
5. Update the README or the comments when the behavior changes.
6. Open a pull request against `main`.
7. Fill in the pull request template.

The repository owner can push directly to `main`. Other contributors use a pull request.

## Commit messages

1. Use the imperative mood. Write "Fix the tab scroll", not "Fixed the tab scroll".
2. Keep the first line short.
3. Explain why in the body when the change is not obvious.

## Tests

1. Run `npm test`.
2. The browser smoke test needs Chromium. It skips when Chromium is not installed.
3. Set `CHROME_BIN` when the browser is in a different path.

## Review

1. A pull request needs one approval.
2. The `test` check must pass.
3. Resolve each review thread.
4. The repository owner can bypass these rules.

## Security

Do not open a public issue for a security problem. Read `SECURITY.md`.
