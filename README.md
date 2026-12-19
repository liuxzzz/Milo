# Milo

**English** | [简体中文](README.zh-CN.md)

Milo is an open-source personal investment assistant. Connect Tonghuashun’s investment ledger, keep a snapshot of your positions on your computer and ask follow-up questions in one chat.

[Data and privacy](#data-and-privacy) · [Product research and open-source references (Chinese)](docs/INVESTMENT-SPRITE-REFERENCES.zh-CN.md) · [AGPL-3.0](LICENSE)

## Quick start

Install Node.js 24.22.3 and start Docker with Compose. Run these commands in the repository root.

```sh
node scripts/setup-local.mjs
docker compose up --build -d --wait
```

[Open Milo on this computer](http://localhost:3000) · [Connect a phone](#on-your-phone)

The setup script creates a local `.env` from `.env.example` and generates a random database password and a separate `MILO_CHAT_TOKEN` to authenticate requests between Web and Agent. It leaves an existing `.env` untouched. If the token is missing, run `openssl rand -hex 32` and set `MILO_CHAT_TOKEN` to the output before starting the stack. Keep `.env` private and out of Git.

## Your first conversation

1. On the host computer, enter a [DeepSeek API key](https://platform.deepseek.com/api_keys) and click **继续**. Milo checks the key with DeepSeek and lists the models available to it.
2. Pick a model and click **开始对话**. To change the key or the model later, select the model name in the composer.
3. Click **连接同花顺** and grant read-only access on Tonghuashun. Milo imports your current stock and fund holdings when you return. An existing grant with no local snapshot also starts an import.
4. Ask “What stocks and funds do I hold?”, “How concentrated are the largest three positions in each currency?” or “What about just the second account?”.

Milo reopens your conversation and reads the local snapshot. Click the position count to refresh it. An incomplete refresh leaves your last successful snapshot intact. The connector currently reads accounts and positions. Historical fills, actual cost, cash flows and live quotes are unavailable in this chat. Milo cannot place orders.

## Data and privacy

- Your computer stores the portfolio, conversation, OAuth grant and model settings. Docker uses the `postgres_data`, `ledger_auth` and `model_settings` volumes. The native Agent defaults to `~/.milo/model/deepseek.json`, a plaintext file with mode `0600`. Protect the host and backups.
- Tonghuashun handles authorization and supplies the holdings over MCP. Revoking access on [its AI connections page](https://tzzb.10jqka.com.cn/pc/index.html#/mcpConnect) leaves your local snapshot in place.
- DeepSeek receives authenticated requests for model discovery and verification. For an answer it can receive your question, recent holdings turns, and tool results including instrument names, symbols, quantities, market values, currencies, weights and timestamps. The tool identifies accounts by number. Portfolio calculations run locally. Keep credentials and personal identifiers out of questions.

Before upgrading, back up the local database. Compose runs migrations automatically. Existing records remain in the database and the holdings chat has its own history. Replacing a CSV snapshot requires confirmation. Existing `DEEPSEEK_API_KEY` and `DEEPSEEK_MODEL` values are used until a model is saved in the UI. The public [v0.1.0 archive](https://github.com/liuxzzz/Milo/releases/tag/v0.1.0) has an older interface.

## Architecture

Next.js and assistant-ui serve a single responsive conversation. Web manages authorization, MCP import and PostgreSQL persistence. It authenticates calls to the persistent Mastra Agent service. Each answer can use one read-only holdings tool against one consistent snapshot. [Architecture](docs/ADR-001-MASTRA.zh-CN.md) · [Web components](apps/web/README.md) · [Development notes](docs/DEVELOPMENT.zh-CN.md)

## Local development

Use **Node.js 24.22.3** (`.node-version`), **pnpm 10.34.9** (`packageManager`), and a running Docker engine.

```bash
node scripts/setup-local.mjs
pnpm install
pnpm infra:up
pnpm db:migrate
pnpm dev
```

The Agent service listens on `127.0.0.1:4111`. [Open Milo](http://localhost:3000)

Local development and the Docker installation above use the same default ports. Run one mode at a time.

## On your phone

Install Tailscale on the host and phone, sign in with the same account, and connect both devices. On the host, run one of the following commands. Use `3330` in place of `3000` for the trial archive, or substitute your configured Web port.

| Private HTTPS port | Command on the host |
| --- | --- |
| 443 (default) | `tailscale serve --bg http://127.0.0.1:3000` |
| 8443 (example) | `tailscale serve --bg --https=8443 http://127.0.0.1:3000` |

In the host’s local `.env`, set `MILO_MOBILE_ORIGIN` to the HTTPS origin printed by Serve, for example `https://your-host.your-tailnet.ts.net:8443`, without a trailing slash. Set `MILO_MOBILE_OWNER` to your Tailscale login. For a source build, run `docker compose up -d web` in the repository root to apply the settings. For the trial archive, run its `./Start-Milo.command` again. For a native install, restart the Web process.

Open that HTTPS address on the connected phone and add it to the home screen. Keep the Web listener on loopback. Configure your model and authorize the ledger on the host first. Keep the host online for mobile chat. [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve)

## Build the Apple Silicon trial archive

From a Git checkout, maintainers can build a trial for an Apple Silicon Mac. Use Python 3.8+, Git, Docker Buildx with Linux ARM64 support, Docker API 1.49+ and Compose 2.24.4+. The output path must be new.

```sh
revision=$(git rev-parse HEAD)
python3 scripts/apple-silicon-trial.py build --rev "$revision" --output ../Milo-Apple-Silicon.tar.gz
python3 scripts/apple-silicon-trial.py verify --rev "$revision" --archive ../Milo-Apple-Silicon.tar.gz
```

The archive includes the selected commit’s source, its AGPL license, the two application images, PostgreSQL 17 and start/stop scripts. The verifier uses the local Git objects and Compose CLI, and prints the archive’s SHA-256. When distributing a build, provide its full commit ID and checksum with the download.

## Code quality

[Ultracite](https://www.ultracite.ai/) configures Biome core rules at the root, with React and Next.js presets in the Web workspace.

```bash
pnpm check         # Lint, format, and import order
pnpm fix           # Safe automated fixes
pnpm lint:doctor   # Diagnose Ultracite configuration
pnpm verify        # Lint, build, typecheck, and foundation tests
pnpm smoke         # Probe an already running local stack
```

See the [development guide (Chinese)](docs/DEVELOPMENT.zh-CN.md) for service configuration, migrations and verification limits. Earlier [local portfolio review](docs/LOCAL-REVIEW.zh-CN.md) and [investment mandate](docs/MILO-PERSONAL-AGENT.zh-CN.md) code and [evaluations](evals/README.md) remain available for developers. The homepage focuses exclusively on Tonghuashun holdings.

## License

Milo is licensed under the GNU Affero General Public License, version 3 only (`AGPL-3.0-only`). If you modify Milo and let users interact with your version over a network, you must offer those users access to its corresponding source code. See the [full license](LICENSE) and [third-party notices](apps/web/THIRD_PARTY_NOTICES.md).
