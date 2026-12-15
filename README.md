# OpenCode Web

[![test](https://github.com/markus1865/opencode-web/actions/workflows/test.yml/badge.svg)](https://github.com/markus1865/opencode-web/actions/workflows/test.yml)

A standalone browser client for a local OpenCode server. Use it to manage
sessions, stream replies and tool output, view images, and answer permission
requests. It also supports the GitHub Copilot CLI as an optional backend.

## Quick start

1. Make sure your local OpenCode service is running and Node.js 22 or newer is available.
2. Clone and start the client:

   ```sh
   git clone https://github.com/markus1865/opencode-web.git
   cd opencode-web
   node opencodeweb-server.mjs
   ```

3. While setup is pending, open the one-time login link printed by the server.
   It opens **Settings → Access**, where you choose a user name and a new
   password twice. You can skip the password for now; a new browser then needs
   a new link printed by a server start.

## Screenshots

All screenshots use fictional data.

![OpenCode Web showing a sample coding session](docs/screenshot.png)

<details>
<summary>Show more screenshots</summary>

![Client settings](docs/settings.png)

![Light theme](docs/light.png)

![Connect panel](docs/connect.png)

![Skill and file mentions](docs/mentions.png)

</details>

## Documentation

| Topic | Guide |
| --- | --- |
| Login, server options, and optional embedding | [Run](docs/guide.md#run) |
| Local files and client settings | [Source viewer](docs/guide.md#local-source-viewer) · [Configure](docs/guide.md#configure) |
| Features, shortcuts, and limits | [User guide](docs/guide.md#what-it-does) · [Limits](docs/guide.md#limits) |
| Optional Copilot backend and terminal plugin | [Copilot CLI](docs/guide.md#copilot-cli-backend) · [Terminal UI](tui/README.md) |
| Development | [Tests](docs/guide.md#test) · [Contributing](.github/CONTRIBUTING.md) · [Security](.github/SECURITY.md) |
