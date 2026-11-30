# Milo

**English** | [简体中文](README.zh-CN.md)

> An open-source personal investment agent.

Give Milo a standing research question, such as “Check whether TSMC’s inventory is improving when new filings arrive.” Your computer stores the mandate, periodically checks corporate filings, and keeps evidence you can review on desktop or phone.

## Try your first mandate

1. Start the local stack below. Pick TSMC or enter another SEC issuer’s CIK, describe what you want to track, and choose a daily or weekly check.
2. Set `SEC_USER_AGENT` in your local `.env` to your application name and a reachable contact email, then restart the service. Your computer checks due mandates while it is running. Open a finding to inspect the source, pause tracking, or end the mandate.
3. Optionally connect a Tonghuashun ledger on the host computer to import holdings with read-only access and review concentration by account and currency. Live acceptance with an owner's account is pending.

**A public example.** TSMC’s 2025 annual filing shows that year-end inventory rose about 0.08% year over year. Finished goods fell while work in process increased. Inventory turnover would give more context before drawing a conclusion. Both years' figures appear in Note 13, page F-35. [TSMC 2025 Form 20-F](https://www.sec.gov/Archives/edgar/data/1046179/000162828026025362/tsm-20251231.htm)

After installing the dependencies, run `pnpm demo:filing` to replay this historical case through the same Mastra workflow. The replay uses figures transcribed from the filing and runs without a database, ledger account, model, or SEC contact.

Standing research covers SEC-reporting issuers. Findings distinguish filing leads from conclusions supported by financial figures. The free-form conversation composer supports local drafts.

Save your investment horizon and research criteria, then ask a mandate to apply them. After reviewing a filing, record your own assessment and reasoning. Later revisions preserve the earlier decisions with their sources. The app interface currently uses Simplified Chinese.

<details><summary>View the mobile filing replay</summary>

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

For a Docker-only installation, run `docker compose up --build -d --wait` from a clone. Compose prepares the database schema before starting the Web and Agent services. Use one startup mode at a time because both use the same ports.

## On your phone

Sign in to Tailscale on both devices as the same owner. Authorize any ledger on the host computer first. In the host’s local `.env`, set `MILO_MOBILE_ORIGIN=https://your-host.your-tailnet.ts.net` and `MILO_MOBILE_OWNER` to your Tailscale login. Restart Milo, then run `tailscale serve --bg http://127.0.0.1:3000` (substitute your Web port if needed). Open the private HTTPS address on your phone and add it to the home screen. Keep the Web listener on loopback and use Serve as its trusted proxy. The host must be reachable to read or update mandates. [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve)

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

## Planning

- [Standing investment mandates and product design (简体中文)](docs/MILO-PERSONAL-AGENT.zh-CN.md)
- [Architecture decision: Mastra (简体中文)](docs/ADR-001-MASTRA.zh-CN.md)

## License

Milo is licensed under the GNU Affero General Public License, version 3 only (`AGPL-3.0-only`). If you modify Milo and let users interact with your version over a network, you must offer those users access to its corresponding source code. See the [full license](LICENSE) and [third-party notices](apps/web/THIRD_PARTY_NOTICES.md).
