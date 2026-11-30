# Milo

**English** | [简体中文](README.zh-CN.md)

> An open-source personal investment agent.

Give Milo a question to revisit when a company publishes new results. For example, “Track SMIC’s gross margin and capacity utilization. How did they change from the previous quarter?” Your computer saves the mandate and the evidence. Open the source on desktop or phone, record your own assessment, and return to it when the next report arrives.

This 29-second replay shows an investor asking Milo to check utilization in the next SMIC filing. The new finding takes them to page 5, where utilization rose from 93.7% to 97.3%. It uses two published reports and compresses the wait between quarters. [Q2 release](https://smic.cdn.shwebspace.com/uploads/6a7d7c4f/ER_EN.pdf) · [Q3, page 5](https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf#page=5)

[Start Milo on your computer](#try-your-first-mandate) · [Connect your phone to that computer](#on-your-phone)

<img src="docs/media/smic-follow-up-demo.gif" width="320" alt="The SMIC mandate on a mobile viewport shows the Q3 gross-margin finding, the prior Q2 assessment, and the separately sourced utilization follow-up." />

## Try your first mandate

**Current version.** Start Docker and download the source for the version you are reading (**Code → Download ZIP** on GitHub). In the extracted folder containing `compose.yaml`, run:

```bash
docker compose up --build -d --wait
```

[Open the source build on the host](http://localhost:3000)

1. Write your investment question on the homepage, or choose **示例问题** (examples). Select **用这个问题新建委托** (use this question), review the company, question and daily or weekly cadence, then select **保存委托** (save) to start tracking. SMIC’s public earnings releases are available without credentials.
2. Leave the host running for the first check. Open the finding and follow the PDF link to compare the cited figures and pages. Save your assessment under **记录我的判断**. You can also leave a question for subsequent disclosures, such as whether utilization improved. When a later filing arrives, Milo shows your previous assessment and checks the follow-up against the new evidence.
3. To personalize research, save your horizon and criteria under **我的投资原则**. Ask the mandate to apply your criteria, or name the indicators you want it to check. You can pause or end tracking at any time.

In the current source build, open **披露收件箱** (filing inbox) to see results from all your mandates. Expand an entry to review the question and its source, then mark it as read when you are done. Your phone and computer share this reading state. Reports collected before the upgrade appear under **全部** (all) and can be added to the reading queue.

If a filing check fails, Milo schedules another attempt in 15 minutes. The host must be running for the check to take place. Select **立即重试** (retry now) on the mandate to bring that check forward. After a successful check, the card shows how many new filings Milo collected. You can return on another device to see that result.

**v0.1.0 trial for Apple Silicon Macs.** Start Docker Desktop, download and extract the trial archive, then run `./Start-Milo.command` in the extracted folder. It loads the bundled images. Use `./Stop-Milo.command` to stop the trial and keep your data. [Download the v0.1.0 trial](https://github.com/liuxzzz/Milo/releases/download/v0.1.0/Milo-v0.1.0-Apple-Silicon.tar.gz) · [Release notes and checksum](https://github.com/liuxzzz/Milo/releases/tag/v0.1.0) · [Open the trial on the host](http://localhost:3330)

The v0.1.0 archive can answer a year-over-year question with a quarter-over-quarter figure. Use the current source build above to start from a question, track earnings and operating cash flow, verify comparison periods, and use the filing inbox.

Watched the demo, got stuck during setup, or tried your own question? Pick the step you reached. [Share trial feedback on GitHub](https://github.com/liuxzzz/Milo/issues/new?template=investment-workflow.yml)

You can start with your own view before any filing arrives. Under **我的投资理由** (my investment thesis), choose an issuer and write why you hold it and what you want to check. Turn that question into a mandate when you are ready. Each new finding keeps the thesis version on file when Milo collected it. The issuer picker also lists companies you have written about, including custom SEC issuers. [See a filing alongside the original thesis on mobile](docs/media/mobile-investment-thesis.png)

| Source | Company and evidence | Setup |
| --- | --- | --- |
| SMIC investor relations | Quarterly earnings releases for SMIC. Milo checks revenue, consolidated profit for the period, net operating cash flow, gross margin and capacity utilization. Each comparison identifies the periods and reports missing figures. | Available by default. [SMIC earnings releases](https://www.smics.com/en/site/company_financialSummary) |
| US SEC | SEC-reporting issuers such as TSMC, NVIDIA and Apple. Enter the issuer’s CIK or select a listed company. Milo checks the filing index and available XBRL figures for the question. | Set `SEC_USER_AGENT` in your local `.env` to the application name and a reachable contact email. Apply the change with your original startup command, or restart the host-native services. |

Optional read-only Tonghuashun import adds a holdings view with concentration by account and currency. Choose **发起跟踪** on a holding to start a research mandate. Confirm the suggested company or select an issuer, enter your question and cadence, then save. The mandate request contains the filing source, issuer, question, cadence and a retry identifier. Account identifiers, quantities and position values stay in the holdings view. Initial authorization happens on the host computer. Verification with an owner’s live ledger is pending. The app interface uses Simplified Chinese.

In Q3 2026, SMIC’s revenue rose 6.14% from Q2. Consolidated profit fell from $733.219 million to $650.925 million, and net operating cash flow fell from $2,522.116 million to $1,182.208 million. Ask about all three in one mandate to compare those movements. [Operating results, page 4](https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf#page=4) · [Cash flow, page 8](https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf#page=8)

The Q3 cash-flow table gives only the current and preceding quarters. Ask for a **year-over-year** comparison and Milo reads the archived release for the same quarter a year earlier. SMIC reported $941.112 million in Q3 2025, so Q3 2026 was up $241.096 million (25.62%). You can check both figures on page 8 of their respective releases. If comparable figures are missing, the finding identifies the gap. [Q3 2026 cash flow](https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf#page=8) · [Q3 2025 cash flow](https://smic.cdn.shwebspace.com/uploads/6915b489/ER_EN.pdf#page=8)

## Try a research workflow from the terminal

With the development dependencies installed, these examples run without a ledger account, database or model.

| Command | Input and output |
| --- | --- |
| `pnpm demo:follow-up` | Downloads two historical SMIC releases. Replays a gross-margin mandate, an example investor decision, and a follow-up about utilization using the next release. |
| `pnpm demo:smic` | Reads SMIC’s latest release online. The default question compares gross margin and utilization with the prior quarter. Run `pnpm demo:smic "How did operating cash flow change year over year?"` to try the year-over-year comparison. |
| `pnpm demo:filing` | Replays figures transcribed from TSMC’s 2025 Form 20-F. After dependencies are installed, the replay runs offline. Note 13, page F-35, reports a year-over-year inventory increase of NT$240.7 million, about 0.08%. [TSMC 2025 Form 20-F](https://www.sec.gov/Archives/edgar/data/1046179/000162828026025362/tsm-20251231.htm) |

To test an investment thesis, save “Did higher utilization drive the improvement in gross margin?” as a SMIC mandate, or run `pnpm demo:smic "Did higher utilization drive the improvement in gross margin?"`. In Q3 2026, SMIC attributed its quarter-over-quarter margin increase to higher utilization and a change in product mix. Utilization also rose in Q2, when the company attributed its margin increase to higher average selling prices and product mix. Tap the page reference in a workspace finding to open the cited PDF page. The live command reads the latest available quarter. Previously saved findings retain their original text. [Q3, page 4](https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf#page=4) · [Q2, page 4](https://smic.cdn.shwebspace.com/uploads/6a7d7c4f/ER_EN.pdf#page=4)

Public sources receive requests for a company or a public document. SEC also receives the configured contact header. Milo processes holdings, research questions, investment criteria and assessments on the host. Any enabled model inference runs through the local Ollama service.

<details><summary>View the TSMC filing replay on mobile</summary>

![Mobile interface displaying a historical TSMC inventory finding, its source and the investor assessment action](docs/media/mobile-filing-replay.png)

</details>

## Architecture

Next.js serves one interface for desktop and mobile. PostgreSQL stores personal research criteria, mandates, filings, and the owner's successive assessments. A persistent Node.js service executes Mastra workflows. An optional local Ollama model uses a tool to inspect evidence. Code validates the references and calculates financial figures. [Architecture decision](docs/ADR-001-MASTRA.zh-CN.md) · [Web components](apps/web/README.md)

For local inference, start Ollama on the Agent host with `OLLAMA_NO_CLOUD=1`, run `ollama pull qwen2.5:1.5b`, and set `MILO_OLLAMA_MODEL=qwen2.5:1.5b` for Milo's host-native Agent service. Milo checks that cloud inference is disabled before each model request. The default Compose installation uses the deterministic financial evidence path. Use the native development setup below to integrate a host Ollama instance.

## Local development

Use **Node.js 24.22.3** (`.node-version`), **pnpm 10.34.9** (`packageManager`), and a running Docker engine.

```bash
cp .env.example .env
pnpm install
pnpm infra:up
pnpm db:migrate
pnpm dev
```

The Agent service listens on `127.0.0.1:4111` and exposes health endpoints only. The homepage handles holdings import independently of the Agent service. [Open Milo](http://localhost:3000)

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
- [Architecture decision: Mastra (简体中文)](docs/ADR-001-MASTRA.zh-CN.md)

## License

Milo is licensed under the GNU Affero General Public License, version 3 only (`AGPL-3.0-only`). If you modify Milo and let users interact with your version over a network, you must offer those users access to its corresponding source code. See the [full license](LICENSE) and [third-party notices](apps/web/THIRD_PARTY_NOTICES.md).
