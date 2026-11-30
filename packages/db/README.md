# Database

`createDatabase({ connectionString })` provides a Drizzle client, its `pg` pool,
an explicit `checkConnection()` probe, and `close()` for shutdown. Importing the
package does not open a connection. Call the probe before reporting readiness.
Use `createDatabase({ fromPgEnvironment: true })` for a deployment configured
with native PostgreSQL variables such as `PGHOST`, `PGDATABASE`, `PGUSER`,
`PGPASSWORD`, and `PGPORT`. The driver resolves the effective host. Milo accepts loopback, a local Unix socket,
or the bundled Compose service named `postgres` inside its container network.
The same host validation applies to the agent runtime before it starts.

Application tables belong to the `milo` PostgreSQL schema. Mastra's
runtime schema is managed separately by `PostgresStore`; do not include its
tables in Drizzle migrations. Drizzle tracks its own migrations in
`milo_migrations.__drizzle_migrations`.

`createLedgerRepository(db)` stores each owner's last complete investment ledger
account list and the positions for each account. Keep the timestamp captured before the upstream read and pass it to
`replaceAccounts(ownerId, accounts, importedAt)`. It atomically returns the latest
committed list. If a slower, older request finishes later, the newer list wins.
For two requests with the same timestamp, the first committed snapshot wins.
`listAccounts(ownerId)` returns `importedAt: null` until the first successful
import. A successful import of an empty ledger returns a timestamp and no accounts.
Positions are replaced atomically with their accounts. Each account's JSONB list
preserves supplied symbols, decimal amounts as strings and missing fields as null.
`sourceAsOf` retains the upstream date or timestamp, including its original
precision, when available. Rows imported before holdings support return
`holdingsImported: false` and an empty list until refreshed. A complete import
of a portfolio with zero holdings returns `holdingsImported: true`.

An investment mandate belongs to the installation's single owner. Its client-generated
request ID makes retries safe. The worker takes a five-minute lease on a due
mandate for an enabled filing source. SEC mandates use the issuer's padded
CIK and filings' SEC accessions. SMIC uses its issuer code and quarterly
report IDs derived from the document contents. Publishing evidence and
advancing the source cursor happen in one transaction. Each response includes the ten latest filings.
A failed check preserves earlier evidence and schedules another try in fifteen
minutes. Pausing or ending a mandate invalidates its lease immediately.

Investors can record a judgment and optional note against a filing already
published for that mandate. Every confirmed assessment is appended. The recent
filing view includes its latest assessment. The mandate timeline returns all
assessments newest-first with the original filing and cursor-based pagination.
A decision can set the question to research when a later disclosure appears.
Omitting the question carries the most recent one forward across the mandate.
An empty question clears it. Clients can send `expectedPriorDecisionId` to
detect a concurrent edit. Replaying a request ID returns its original judgment.

The worker claims the current judgment together with its originating filing.
Saving a new judgment invalidates an in-flight check so a new worker can pick
up the change. A later-dated filing records the judgment used and the answer
to its follow-up question when available. Previously published findings retain
their original link and answer. The source evidence stays in a separate field.

An optional investment profile records the owner's stated horizon and research
criteria. Each worker claim reads the then-current profile on the local system.
Updates and clearing require the revision shown to the editor. A cleared
profile keeps an empty revision to protect against stale saves from other devices.
Public-source reads use issuer or report identifiers. Private preferences stay on the host.

To run the PostgreSQL integration tests, point `MILO_TEST_DATABASE_URL` at a
disposable local PostgreSQL database with no existing mandates or investment profile and run `pnpm --filter @milo/db test`. The tests
apply Milo's migrations and remove their generated fixture owners on completion.

Set `DATABASE_URL` before running `db:generate`, `db:migrate`, or `db:studio`.
Run the root workspace commands to load the root environment consistently.
When business tables are added, generate and review migrations before applying
them; business schema changes are not performed automatically on service start.
