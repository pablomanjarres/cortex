<p align="center">
  <a href="https://pablomanjarres.com/oss/cortex"><img src=".github/banner.webp" alt="Cortex" width="100%" /></a>
</p>

<p align="center"><img src=".github/logo.svg" alt="Cortex" width="420" /></p>

Cortex is a local-first macOS dashboard for daily plans, habits, coursework, contacts, calendars, and finances. Personal data stays encrypted on your Mac. A local API and MCP server let agents work with the same records.

[App page](https://pablomanjarres.com/oss/cortex) · [Project notes](https://pablomanjarres.com/portfolio/projects/cortex)

## Run locally

Requires macOS on Apple Silicon and Node.js 22.12 or newer.

```bash
npm install
npm run electron:dev
```

For a web-only development view, run `npm run dev`. Native calendar and Keychain features require Electron.

## Build

```bash
npm test
npm run electron:build
```

The packaged app is written to `release/mac-arm64/Cortex.app`. Back up the installed app before replacing it.

## Agent access

Keep Cortex running, then build its MCP server:

```bash
cd mcp-server
npm install
npm run build
```

Point your MCP client at `node /absolute/path/to/cortex/mcp-server/dist/index.js`. The server uses the app's local API on port 3456. Phone access requires your own Tailscale network.

Cloud billing setup is in [docs/cloud-cost-setup.md](docs/cloud-cost-setup.md). Use read-only cloud credentials.

The [Project time API](docs/work-hours-api.md) supports timer ownership and PR attachments for saved work sessions.

[Phone gym setup](docs/gym-phone.md) covers HTTPS access, workout recovery, screen control, and rest notifications.

[Cortex on iPhone](docs/iphone-app.md) covers installing the iPhone app with a free Apple ID.

[Cortex on Windows](docs/windows-desktop.md) covers a Windows copy that works while the Mac is off and syncs when it's back.

## Brand assets

The original abstract symbol, custom lettering, and combined logo live in [public/brand](public/brand). Run `npm run brand:generate` to rebuild the app, tray, favicon, and PWA icons from the symbol SVG.

## License

[MIT](LICENSE).
