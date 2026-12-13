# Milo

**English** | [简体中文](README.zh-CN.md)

> An open-source personal investment agent for long-term shareholders.

Use **新建委托** to record why you own a business and what to check when it reports. Flag year-over-year declines in revenue, gross margin, or operating cash flow. Open **长期跟踪** to compare the original thesis with the source documents, record your judgment, and set a follow-up. This workflow runs on your host without a brokerage account or cloud model. Existing source installations should run `pnpm db:migrate` for migration 0016 before starting the services.

[Phase 1 research and design (Chinese)](docs/MILO-PHASE-1.zh-CN.md) · [Desktop review](docs/media/phase-1-review.png) · [Mobile reading](docs/media/phase-1-mobile.png)

Start a conversation for each investment question or company. Pick it up later from the research sidebar. Ask which stocks are in your last imported portfolio, or how SMIC's quarterly operating cash flow changed year over year. Follow up with “Which page shows last year's number?” Milo can consult local records and company filings as the conversation requires.

## Start chatting

For a new installation, copy `.env.example` to `.env` in the repository root. Set your `DEEPSEEK_API_KEY`. Run `openssl rand -hex 32` and enter the output as `MILO_CHAT_TOKEN` in that same file so the Web and Agent services can authenticate each other. Chat defaults to `deepseek-flash`. Start Docker and run:

```sh
docker compose up --build -d --wait
```

[Open Milo on this computer](http://localhost:3000) · [Connect a phone](#on-your-phone)

- **Personal records.** Ask about holdings, investment principles, company theses, mandates or recently collected filings. Choose **导入持仓快照** in the top-right corner of the workspace, then **导入当前持仓**. On first use, authorize read-only access to your Tonghuashun ledger on the host computer. The import resumes when you return and shows the account count, position count and import time.
- **Public filings.** Name the company, measure and comparison period. SMIC quarterly releases are available by default. US SEC filings require `SEC_USER_AGENT` with the application name and a reachable contact address.
- **Recurring research.** Ask “Track SMIC operating cash flow year over year every week.” Later, ask what new disclosures your mandates have collected. Keep the host running for background checks.

**Data handling.** The database and API credentials stay on the host. The conversation context and tool results needed to answer a question are sent to the official DeepSeek API. These can include positions, amounts and investment preferences when requested. PostgreSQL on your host stores each conversation. Desktop and authorized mobile browsers can reopen the same history. Only the selected conversation supplies the transcript for a reply. Unsent drafts stay in their browser tab.

The public [v0.1.0 trial archive](https://github.com/liuxzzz/Milo/releases/tag/v0.1.0) contains the earlier interface. Use the current source build for DeepSeek chat.

## Try a research workflow from the terminal

With the development dependencies installed, these examples run without a ledger account, database or model.

| Command | Input and output |
| --- | --- |
| `pnpm demo:follow-up` | Downloads two historical SMIC releases. Replays a gross-margin mandate, an example investor decision, and a follow-up about utilization using the next release. |
| `pnpm demo:smic` | Reads SMIC’s latest release online. The default question compares gross margin and utilization with the prior quarter. Run `pnpm demo:smic "How did operating cash flow change year over year?"` to try the year-over-year comparison. |
| `pnpm demo:filing` | Replays figures transcribed from TSMC’s 2025 Form 20-F. After dependencies are installed, the replay runs offline. Note 13, page F-35, reports a year-over-year inventory increase of NT$240.7 million, about 0.08%. [TSMC 2025 Form 20-F](https://www.sec.gov/Archives/edgar/data/1046179/000162828026025362/tsm-20251231.htm) |

To test an investment thesis, save “Did higher utilization drive the improvement in gross margin?” as a SMIC mandate, or run `pnpm demo:smic "Did higher utilization drive the improvement in gross margin?"`. In Q3 2026, SMIC attributed its quarter-over-quarter margin increase to higher utilization and a change in product mix. Utilization also rose in Q2, when the company attributed its margin increase to higher average selling prices and product mix. Open a cited page link in the conversation to check the original release. The live command reads the latest available quarter. Previously saved findings retain their original text. [Q3, page 4](https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf#page=4) · [Q2, page 4](https://smic.cdn.shwebspace.com/uploads/6a7d7c4f/ER_EN.pdf#page=4)

## Architecture

Next.js and assistant-ui serve the research workspace on desktop and mobile. The Web server authenticates the owner and calls the persistent Node.js Agent service. Mastra runs the DeepSeek tool loop. PostgreSQL stores holdings, owner preferences, mandates and filing evidence. Financial workflows validate periods, calculate changes and cite the source. An optional local Ollama model can still select evidence in background filing workflows. [Architecture decision](docs/ADR-001-MASTRA.zh-CN.md) · [Web components](apps/web/README.md)

## Local development

Use **Node.js 24.22.3** (`.node-version`), **pnpm 10.34.9** (`packageManager`), and a running Docker engine.

```bash
pnpm install
pnpm infra:up
pnpm db:migrate
pnpm dev
```

Configure the host’s `.env` as described under “Start chatting”. The Agent service listens on `127.0.0.1:4111`. [Open Milo](http://localhost:3000)

Local development and the Docker installation above use the same default ports. Run one mode at a time.

## On your phone

Install Tailscale on the host and phone, sign in with the same account, and connect both devices. On the host, run one of the following commands. Use `3330` in place of `3000` for the trial archive, or substitute your configured Web port.

| Private HTTPS port | Command on the host |
| --- | --- |
| 443 (default) | `tailscale serve --bg http://127.0.0.1:3000` |
| 8443 (example) | `tailscale serve --bg --https=8443 http://127.0.0.1:3000` |

In the host’s local `.env`, set `MILO_MOBILE_ORIGIN` to the HTTPS origin printed by Serve, for example `https://your-host.your-tailnet.ts.net:8443`, without a trailing slash. Set `MILO_MOBILE_OWNER` to your Tailscale login. For a source build, run `docker compose up -d web` in the repository root to apply the settings. For the trial archive, run its `./Start-Milo.command` again. For a native install, restart the Web process.

Open that HTTPS address on the connected phone and add it to the home screen. Keep the Web listener on loopback. The host must be online to read or update mandates. To import holdings, authorize the ledger on the host first. [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve)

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

See the [development guide (简体中文)](docs/DEVELOPMENT.zh-CN.md) for environment variables, package boundaries, database migrations, and validation limits.

Tell us about a public company and one question you tried. Include the filing page if the result missed something. Please keep account details on your own device. [Share workflow feedback](https://github.com/liuxzzz/Milo/issues/new?template=investment-workflow.yml)

The optional local-model evaluation measures whether the model actually used the evidence tool for six financial questions and left an unsupported topic uncited. [Run the seven public examples](evals/README.md)

If this workflow is useful to you, give Milo a star to help other investors find it. [Milo on GitHub](https://github.com/liuxzzz/Milo)

## Planning

- [Standing investment mandates and product design (简体中文)](docs/MILO-PERSONAL-AGENT.zh-CN.md)
- [V1.0 eight-week plan (简体中文)](docs/MILO-V1-PLAN.zh-CN.md)
- [Product and open-source research (简体中文)](docs/COMPETITORS.zh-CN.md)
- [Architecture decision: Mastra (简体中文)](docs/ADR-001-MASTRA.zh-CN.md)

## License

Milo is licensed under the GNU Affero General Public License, version 3 only (`AGPL-3.0-only`). If you modify Milo and let users interact with your version over a network, you must offer those users access to its corresponding source code. See the [full license](LICENSE) and [third-party notices](apps/web/THIRD_PARTY_NOTICES.md).
