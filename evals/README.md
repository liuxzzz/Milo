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
