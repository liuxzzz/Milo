# Local portfolio review

Use a **fresh, disposable** Compose project with its own volumes, unused loopback ports and a new `MILO_CHAT_TOKEN`. No provider key is needed. The following example assumes a fresh checkout initialized with `node scripts/setup-local.mjs`. Choose a new project name for each run.

```sh
export PORT=3377 AGENT_PORT=4177 POSTGRES_PORT=55377
docker compose -p milo-review-test up --build -d --wait
node scripts/smoke.mjs
node evals/local-review/run.mjs --isolated http://127.0.0.1:3377
docker compose -p milo-review-test down
```

The [HTTP scenario](local-review/run.mjs) refuses an existing portfolio or journal. It previews and imports synthetic trades, checks cost and hold scenarios, concurrent replacement, incomplete valuations, per-currency results, two holdings snapshots and an allocation simulation. After clearing the journal, it retries the original upload and checks for a conflict. It reads back the conversation and keeps synthetic holdings and messages in the disposable volumes. Remove only your test volumes when done. Never target a personal workspace.

# Financial evidence selection

Run `pnpm eval:selection` from the repository root after installing the development dependencies. Start a local Ollama daemon with cloud inference disabled and install `qwen2.5:1.5b`. The command uses that model by default. Set `MILO_TEST_OLLAMA_MODEL` to compare another installed model.

The evaluation downloads SMIC’s public Q3 2026 earnings release. Before scoring, it checks the PDF edition and verifies three reference values against their pages. The seven public questions run through Milo’s production Mastra research tool and its indicator catalog. Ollama runs on the host. The benchmark needs no user workspace or database. [Question set](smic-selection.json) · [SMIC Q3 release, pages 1 and 5](https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf)

For the six answerable questions, a pass requires an actual tool execution, reading exactly the expected indicators and returning their source-backed evidence IDs. A deterministic fallback cannot earn a pass. For the question about a board appointment, the pass condition is zero indicators read and zero citations returned. The output shows whether the tool executed. The process exits with a failure if any case misses its expectation.

## Recorded run

On November 30, 2026, Ollama 0.40.19 ran Qwen2.5 1.5B Q4_K_M (model digest prefix `65ec06548149`) with cloud inference disabled. Both revisions used the same cases, model and PDF edition `smic-2026q3-47def3df22eaaa2b`.

| Run | Exact selections on six answerable cases | Unsupported question |
| --- | ---: | --- |
| Previous release `9c73614` | 1/6 | Zero reads and citations |
| Revised tool and personal-criteria instructions | 6/6 | Zero reads and citations |

These seven cases are a development regression set used while tuning the tool instructions. In a separate trial, the broader phrase “quarterly turnover” produced no evidence. Model size, wording and language can affect results.

## Investor chat acceptance

Run `pnpm eval:chat` from the repository root with Docker Compose, Python 3, and a working `DEEPSEEK_API_KEY` in the environment or the repository’s private `.env`. The evaluator creates an isolated Compose project with ephemeral local ports, its own credentials and empty data volumes. It sends synthetic portfolio data and public filing excerpts to the configured DeepSeek model. It removes the evaluation containers and volumes when it exits.

The scenario starts with two fictional USD positions worth 510 and 140 and a personal investment rationale. It replays SMIC's Q2 and Q3 releases through the mandate repository, including a duplicate delivery, then checks the chat and inbox HTTP endpoints. After restarting the services it checks the delivery receipt, the unread state and the citation to page 8 of Q3. The chat must return the portfolio weight of 78.46%, identify a missing cost basis, and retrieve distinct thesis revisions with their source. Conflicting revisions, a failed database insert, duplicate confirmations and a disclosure-specific judgment are checked against PostgreSQL.

Each turn prints the synthetic question, request ID and tool names observed during model execution. The evaluator requires tool execution for holdings lookup, a displayed filing, thesis history and extraction of a personal disclosure judgment. A read receipt or a confirmation is handled directly by the service. The clock and publication inputs are controlled by the fixture. Live issuer polling, broker authorization and physical mobile devices require separate checks. [Scenario](investor-chat/run.py) · [Publication fixture](../apps/agent-service/evals/replay-investor.mjs) · [Q2 filing, page 8](https://smic.cdn.shwebspace.com/uploads/6a7d7c4f/ER_EN.pdf#page=8) · [Q3 filing, page 8](https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf#page=8)

On December 1, 2026, a local run with `deepseek-flash` completed 24 chat turns and passed all 23 scenario assertions. The source value on Q3 page 8 was 1,182,208 thousand USD. The answer cited that page and returned 1,182.208 million USD. Both the initial disclosure judgment and its revision remained in the database after replaying the confirmation.
