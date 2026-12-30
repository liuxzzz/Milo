# Milo

**English** | [简体中文](README.zh-CN.md)

Milo is an open-source personal investment assistant. Connect Tonghuashun’s investment ledger, keep a snapshot of your positions on your computer and ask follow-up questions in one chat.

[Website](https://liuxzzz.github.io/Milo/) · [Data and privacy](#data-and-privacy) · [Product research and open-source references (Chinese)](docs/INVESTMENT-SPRITE-REFERENCES.zh-CN.md) · [AGPL-3.0](LICENSE)

## Quick start

### Try Milo on an Apple Silicon Mac

You need Docker Desktop with Compose 2.24.4 or later. The archive includes the images, source and launchers. Local reviews work without an API key or a separate Node.js installation.

1. Download [Milo-v0.2.0-Apple-Silicon.tar.gz](https://github.com/liuxzzz/Milo/releases/download/v0.2.0/Milo-v0.2.0-Apple-Silicon.tar.gz) and [SHA256SUMS.txt](https://github.com/liuxzzz/Milo/releases/download/v0.2.0/SHA256SUMS.txt) to the same folder. GitHub’s automatic source archives on the [v0.2.0 release page](https://github.com/liuxzzz/Milo/releases/tag/v0.2.0) omit the images and launchers.
2. In that folder, run `shasum -a 256 -c SHA256SUMS.txt`. After it prints OK, extract into a new folder and start Docker Desktop. **Upgrading?** Keep the old installation and [back up and migrate a copy](docs/BACKUP-RESTORE.zh-CN.md#apple-silicon-试用包升级) before starting the new version.
3. For a clean install, double-click `Start-Milo.command` or run `./Start-Milo.command` in the extracted folder. Open the URL printed in Terminal, normally [localhost:3330](http://localhost:3330). Choose **仅使用本机复盘** to try local mode. Use `Stop-Milo.command` to stop the services and retain your data.

This Docker-based trial is unsigned and has no Apple notarization. Verify the source and checksum first. Keep the extracted directory and hidden configuration private. The included `TRIAL.zh-CN.md` has detailed instructions in Chinese.

### Run from source

Install Node.js 24.22.3 and start Docker with Compose. Run these commands in the repository root.

```sh
node scripts/setup-local.mjs
docker compose up --build -d --wait
```

[Open Milo on this computer](http://localhost:3000) · [Connect a phone](#on-your-phone)

The setup script creates a local `.env` from `.env.example` and generates a random database password and a separate `MILO_CHAT_TOKEN` to authenticate requests between Web and Agent. It leaves an existing `.env` untouched. If the token is missing, run `openssl rand -hex 32` and set `MILO_CHAT_TOKEN` to the output before starting the stack. Keep `.env` private and out of Git.

## Your first conversation

These steps describe the current source build. In the published v0.2.0 archive, select **仅使用本机复盘** first. Allocation, memory and scheduled reviews are in **本机复盘**. The archive uses **继续** and **开始对话** for model setup.

**Local review** opens directly when no model is configured. You can review saved holdings and filings. If you only have monthly reports, Milo opens the last saved month you selected in this tab or the latest available month. In **本机复盘**, select a saved month for **综合复盘**, **操作习惯** or **资产变动**. Choose **本机提问** to ask about account results (各账户盈亏) or transactions (交易流水).

If you have neither a Tonghuashun snapshot nor a saved month, select **单独同步月报** and choose a month. If prompted, connect Tonghuashun on the host computer. When you return, reopen **单独同步月报**, check the month and select **同步并开始复盘**. This imports the monthly report without importing positions or replacing a CSV.

For a longer review, open **按区间补齐月报** from **单独同步月报** or **本机复盘**. Choose 1–13 consecutive months. **核对范围** checks local coverage. Once you confirm, the host fetches missing or short reports in order, waiting at least 40 seconds between months. You can close the tab and return to check progress. After an interruption, choose **上次范围** and review the remaining gaps. To fetch new trades for a day already covered, use **重新同步** for that month.

For a first holdings import, select **连接同花顺** on the host and then **同步持仓** when you return. From a monthly report, open **持仓设置** to find these controls. If you have CSV holdings, only **替换并同步** authorizes replacing them. Authorization and imports require network access. You can save investment principles and set up daily, weekly, or monthly reviews before connecting a ledger. Use **设置 DeepSeek** later if you want to enable holdings chat. Your current review stays local.

**Holdings chat with DeepSeek**

1. On the host, open **设置 DeepSeek**, enter a [DeepSeek API key](https://platform.deepseek.com/api_keys) and select **验证密钥** to see the available models.
2. Pick a model and select **保存**. Your review stays local. Once you have a Tonghuashun snapshot, select **切回 DeepSeek** to enable holdings chat. Check the data sharing notice below the composer.
3. Ask “What stocks and funds do I hold?” or “How concentrated are the largest three positions in each currency?” To update the model or key, select the model name in the holdings chat composer.

If a model is already configured and the tab has no local review selected, Milo imports holdings on return from authorization or when it finds a valid grant without a snapshot. Replacing CSV holdings still requires confirmation.

Milo reopens your conversation and reads the local snapshot. Click the position count to refresh it. Milo cannot place orders and does not provide live quotes.

If a sync returns incomplete data or conflicting accounts, dates or currencies, Milo explains the problem and keeps the saved copy. Select **本机提问** to use a saved month. If the connection drops after submission, Milo checks the local records. Review the saved time and counts before syncing again. **重新读取** only reads local records.

Choose **持仓分布** below the composer to view the latest snapshot without syncing a month. Account and currency filters appear when there is a choice. Select a position such as `H1` for details and select it again to return. Each page lists up to six positions. After a sync, choose **持仓分布** again to see the new snapshot.

Milo divides each position’s market value by the total value of securities in that currency across the selected accounts. Cash is excluded. The answer gives the total value, the largest weight and the combined weight of up to three leading positions per currency. The chart lists individual positions. If the ledger omits holding currencies, Milo shows a count of records by account and leaves their market weights unspecified.

Select a position and choose **调仓试算**, or ask “试算 H1 调至 10%”. Enter a target weight from 0 to 100 with up to four decimal places. Try “那 15% 呢？” to compare another target against the same snapshot. Milo holds the original total fixed, keeps sale proceeds in cash and funds increases by reducing the other positions in that currency in proportion to their values. The local estimate assumes unchanged prices and ignores taxes, fees, slippage and lot sizes. It leaves your holdings untouched and places no orders.

In the allocation chart, select **持仓财报** or type the same phrase to see all matched companies. Choose a company such as `F1`, or select a position such as `H1` and click **H1 的财报**. Milo matches current Tonghuashun stock holdings in SMIC, TSMC, NVIDIA and Apple. It skips funds, CSV holdings and ambiguous matches.

Each company lists up to three mandates per page, with the latest local filing for each. Select **查看历史披露** or ask **第2项委托的历史披露** using a mandate number on the current page. History shows three filings per page, newest filing date first. For the same date, the most recently collected filing appears first. Select **返回委托列表** to return to the original page.

In the history, expand **核对结果与原文** to see the question and rationale at the time of review, the source and your latest assessment of that filing. **刷新历史披露** returns to the first page of the mandate’s history. Both refresh options, **刷新历史披露** and **刷新财报**, read local records without fetching new filings.

To start tracking, select **新建委托**, confirm the company, question and frequency, then click **保存委托**. Scheduled SEC checks require `SEC_USER_AGENT` on the host.

Open **个人记忆** from the welcome screen or below the composer. Set your goal, horizon and risk preference separately and add principles one at a time. You can also type a single command such as **记住我的投资期限是5年**, **记住单只持仓占比不超过20%**, **M1 改成关注毛利率**, **忘记第1条原则** or **清空个人记忆**. Check the current rule number and preview, then select **确认保存** or **确认删除** to apply the change.

Try **记住我的投资目标是十年后退休** to save a retirement goal. To check a drawdown limit for each account, enter **单账户最大回撤不超过 15%** under **风险偏好** and open **综合复盘**. Milo checks recorded NAV observations against the current cap. General preferences and portfolio-wide limits remain descriptive. Goals never trigger trades.

Save **单只持仓占比不超过 20%** as a standalone rule and select **核对持仓**. Milo uses the last synced Tonghuashun snapshot across all accounts. It divides each position’s value by the combined value of stocks and funds in the same currency, excluding cash. A weight of exactly 20% is within the limit. **无法核对** means there is insufficient data to verify it.

To check filings against your principles, save a rule such as **关注毛利率** or **优先看经营现金流**. When creating a mandate, choose a company, leave the question blank and select **按我的投资原则核对最新披露**. Review the metrics matched for that source before saving. Milo reads your current principles at each check. To keep tracking a specific metric, name it in the question. Named metrics take priority.

To change the focus, edit the original rule. For example, replace **关注毛利率** with **只看产能利用率**. Each rule applies independently, so metrics in other rules still count. Changes apply to checks picked up after the edit. Existing findings and separate follow-up questions stay intact.

Select **本机复盘** to sync a single month, even if there are no open positions. Ask in Chinese about account profit and loss (各账户盈亏), transactions (交易流水), cash movements (资金变动), closed stock positions (清仓记录) or daily results (每日盈亏). Use **下一页** for more rows or **切回 DeepSeek** to resume holdings chat. Current-month queries run through today in Shanghai. The ledger may lag. For a different period, ask **这周主要赚在哪？** (what drove this week’s gains?) and follow up with **上周呢？** (and last week?) or **亏的呢？** (what lost money?). Weeks start on Monday in Shanghai.

In **本机复盘**, choose a synced month and select **操作习惯**. Milo checks trading frequency, repeated trades, same-day buys and sells, and deviations from your principles on the host. Select a group such as `G1`, then an entry such as `E1` to check the original fee and note. Choose **返回操作习惯** to return to the groups.

Choose **资产变动** or ask **10月到11月净转入多少，实际赚了多少**. Milo separates the asset change, net deposits, investment profit or loss, and any unexplained difference for each account. Dividends appear separately. Follow up with **只看账户1**, **按月明细**, **收益归因**, or **交易时间线**. For a partial date range Milo uses only available asset and daily profit records. It cannot allocate monthly transfers to individual days.

Ask **根据我过去一年的交易，分析一下我的投资风格** to review activity over the trailing year, which can span 13 monthly reports. For year-to-date activity ask **今年的交易风格**. In **交易风格**, open any active month to check its records. A change in trade direction across dates cannot establish a holding period or explain why you traded.

Ask **我是不是经常追涨杀跌？** to compare each stock trade day with the previous close-to-close move. Open **补充交易前行情** inside **本机复盘** to download a monthly template. Keep market labels and symbols as text. Supply two consecutive prior closes on the same adjustment basis and confirm that the posting date is the trade date. Merge all months before confirming a replacement. Milo counts purchases after a rise of at least 3% and sales after a fall of at least 3% separately. Missing quotes and same-day round trips stay outside the rates. [Method and limits](docs/DEVELOPMENT.zh-CN.md#交易前行情与追涨杀跌).

Save trading rules separately in **个人记忆**. Examples include **每日交易不超过3笔** and **每月交易不超过10笔**. These caps apply across all accounts and are skipped when you filter to one account. **同一证券同日不双向交易** checks for buys and sells of the same security in one account on the same day. A report compares past trades with the rules saved when it was generated. A deviation does not establish which rules applied at the time of the trade.

Open **定期复盘** from the welcome screen or below the composer. Daily, weekly, and monthly reviews are off by default. Confirm each plan separately. At 09:00 Beijing time, a daily review covers the previous calendar day, including weekends and holidays. Missing profit figures stay unknown. The weekly review runs on Monday for the previous week. The monthly review runs on the first day of the month for the previous calendar month.

Choose **全部提醒** for every report or **仅原则偏差** for deviations only. Alerts appear only in Milo. Both settings flag missing ledger months. Open **待补同步** and select **打开月报同步** to sync them manually. Follow-ups from a report use the same dates and the latest local records and principles.

Open **持仓变化提醒** under the bell to opt in to local [holding change alerts](docs/DEVELOPMENT.zh-CN.md#持仓变化提醒). Each import is compared with the preceding snapshot from the same source. A change in a listing does not prove a trade. For consistently valued THS holdings, Milo can also flag the first crossing of a saved single-position limit. The watch does not connect to THS or send external notifications.

Ask **交易时间线** for the selected month's transaction timeline, or **11月30日到12月4日的交易时间线** for a date range. Each page shows up to six entries, newest first, by posting date or fund confirmation date. A shared date does not establish the order of execution. Select a row for its fee and note, then choose **返回时间线** to return to the same page. Monthly references look like `#1-3` and date-range references like `L1`.

Choose **综合复盘** to cross-check cash flows, profit attribution, drawdowns, trades and saved rules. Expand an account to inspect the evidence, then choose **返回综合复盘**. An optional offline Ollama model can prioritize checks. [How the review works](docs/DEVELOPMENT.zh-CN.md#综合复盘)

Select an ordinary stock sale and choose **假如当时没卖** to compare holding those shares with the actual net proceeds. Supply a valuation date and a hypothetical price in the original currency. Ask **那 15 呢？** to change only the price. This local comparison excludes later trades, distributions, splits, interest and exit fees. [Calculation details](docs/DEVELOPMENT.zh-CN.md#假如当时没卖)

In a monthly report, try **交易流水**, **只看基金账户**, then **第一笔的手续费和备注**. Milo keeps the fund filter and asks you to choose a reference if several entries share that date. After paging, ask **本页第一笔的手续费** for the fee on the first visible row. Use **所有账户的最近一笔** to search across all accounts again.

For a CNY-denominated off-exchange fund, ask **最近一笔赎回的费用** or select a redemption and choose **试算赎回费**. Sync every month from a zero opening balance through the redemption. Enter the NAV per unit, valuation date and applicable fee schedule. Confirm that the fund uses FIFO, counts days between confirmations and rounds each lot’s fee to the nearest fen. Optionally enter the actual fee and net proceeds to compare them with the estimate. Ask **按批次明细** to check each lot. The inputs stay in the local conversation.

Ask **最近一次清仓的交易时间线** to follow a closed stock position from its first purchase to the final sale. Milo labels opening trades, additions, reductions and exits when it can verify the running quantity. Select a step such as `T2` to check the original ledger entry. Only the latest timeline in the selected review month accepts follow-ups.

Ask **盈亏日历** for the selected month or **11月的盈亏日历** for November. The calendar shows one locally synced month at a time. Weeks start on Monday. Use **下一页** or **上一页** to page through accounts, up to two per page. Ask **账户1哪天亏得最多** to find the largest daily loss in account 1. Milo counts only known daily amounts for each account, skips missing values and lists every date tied for the largest gain or loss.

Select a date with records to see the daily result, reconciliation status and number of ledger entries. Milo flags differences between the account result, the ledger calendar and the sum of instrument contributions. The count includes all ledger entries for that date. Look up securities trades separately. You can open older calendars for details. The buttons for daily attribution and trades are available when the calendar is the latest answer and the composer still has the same review month selected.

You can also ask **账户1 3号的收益归因** about the third day of the displayed month, then **那天的交易流水** for that day's trades. If the list includes `L1`, ask **L1 的手续费和备注** for the fee and note. Use **返回日历** to return to the calendar.

Ask **最近三个月的收益曲线** for a three-month return curve, then **账户1最大回撤是多少** for account 1's maximum drawdown. Milo calculates each account separately from at least two positive net asset value (NAV) index readings synced locally. Cumulative returns start from a reference reading before the period, or the first reading in the period if no earlier reference is available. To join adjacent months, the next month's opening reference must share the date of the previous month's last reading. If that date is missing, sync the affected months again.

Maximum drawdown is the largest percentage decline from a peak to a later trough. The recovery date is the first recorded date after the trough when the index reaches or exceeds that peak. Ask **回撤期间哪些股票拖累了我** for stocks that contributed losses, then **那段时间的交易流水** for transactions. Both queries cover the day after the peak through the trough date, inclusive. Ask **返回曲线** to return to the chart, then **账户1 谷底当天的盈亏日历** to check the trough date on account 1's calendar.

Select **逐日归因** below the curve or ask **账户1 回撤期间哪天亏得最多** to see the largest daily loss during the drawdown. Each page lists up to six dates, including days with only transaction records. Milo shows the biggest losing and gaining instruments only when the account, calendar and instrument totals agree. Select **当日交易流水**, ask **L1 的手续费和备注** to check the fee and note, then select **返回回撤明细** to return to that page.

Ask **11月30日到12月4日的收益归因** to span two months, or **今年以来的收益** for the year to date. Sync each month in the range first. Older imports may need a fresh sync to add daily instrument data. Milo sums only recorded days within each account. It flags dates that fail reconciliation and never fills missing days with zeroes.

Ask **收益归因** for each account’s largest gains and losses and a chart of instrument contributions. Follow up with **哪些股票赚钱了** and **亏的呢** to filter by sign. Milo checks the ledger’s daily figures and account totals, shows any unexplained difference separately and leaves missing currencies unknown. Sync older months again to add contribution data.

Ask **这周和上周比，哪些股票由盈转亏？** to find stocks that went from a gain last week to a loss this week. Follow up with **那扭亏的呢？** for reversals in the other direction. Milo compares two non-overlapping periods in chronological order, subtracting the earlier profit or loss from the later one. The chart includes only instruments with an amount in both periods. Ask **B1 同期有没有加仓？** using a reference on the current page to check trades and holdings in each period.

Ask **最近三个月，哪些股票持续拖累我的收益，哪些股票正在改善？** for stocks that lost money every month or improved each month. This includes the current month through today. Ask **最近三个完整月的收益趋势** for the last three full calendar months, excluding this month. You can also name separate periods, as in **7月、9月和11月的收益趋势**. Milo compares 3–12 non-overlapping periods in chronological order and skips the gaps. It compares profit and loss amounts without adjusting for period length or calculating rates of return.

The first question lists each stock once per account if it meets either condition. Ask **只看持续拖累且逐期改善的股票** to require both. A series of `−90 → −60 → −20` qualifies because the stock lost money each time and the loss shrank each period. You can also filter for gains in every period (**持续盈利**) or a decline each period (**逐期下降**). A tie breaks a rising or falling trend. If any period lacks an amount, Milo skips the trend label and chart for that instrument.

Read the **多期盈亏贡献** chart from left to right and open **逐期日期与金额** for exact dates and amounts. Ask **下一页** or **上一页** to change pages. Use a reference on the current page to ask **R1 第2期的交易流水** for trades or **R1 第2期的仓位** for a stock position. Period 1 is the earliest. Each follow-up opens one period. Repeat the original question to pick another period or refresh the references after syncing a revised report.

Ask **这周的仓位变化图** or **这周我到底加仓了吗？** to review stock purchases, sales and net units. Each page lists up to five stocks. Select a stock or reply with a reference such as `P1`, then ask **这只股票还剩多少？** or **上周呢？**. **本月哪些股票加仓了** lists verified additions only. A net purchase can also be an opening trade.

From a stock's details, check its trades or profit attribution, or use **返回仓位图** to return to the original page. After comparing two periods, ask **B1 的同期仓位变化图** to review both periods for that stock. Select **这只股票的同期交易流水** for the trades or **这只股票的两期盈亏** for the profit and loss comparison. The buttons are active only on the latest answer while the original review month is selected. Older charts remain available to view.

Position weight equals the stock’s market value divided by total account assets in the same currency at that time. A rise from 10% to 15% is an increase of 5 percentage points. Ask **账户总资产影响了多少个百分点** to see the effects of share count, value per share and total account assets. This breakdown requires a holding at both ends of the period, quantities that reconcile with trades, a consistent currency and complete valuations. Market value changes include trades and cannot establish investment returns.

To verify a change in weight, Milo needs local Tonghuashun snapshots from the close of the day before the start date and the close of the end date. Account totals must match the synced ledger records. If either snapshot is missing, you can still check trade quantities. Any bar in that list row shows only the split between shares sold and bought. Syncing a monthly report cannot recreate old snapshots.

The latest snapshot shows the ledger’s reported unit cost. When both snapshots reconcile with the trades and the order of execution is clear, expand **已核对的持仓变化** to review up to 32 trades. With consistent currencies and sufficient cost and trade data, Milo can also recalculate the remaining cost using a fee-inclusive moving average.

Ask **11月30日到12月4日的交易流水** for transactions across a month boundary or **B1 的同期交易流水** after a comparison. The two-period list skips dates between the periods. Pick a reference on the current page and ask **L1 的费用和备注** for the fee and note. Use **返回列表** to return to the list or **返回两期盈亏** to revisit the comparison. The display order of same-day trades does not establish execution order.

Select an ordinary stock sale and choose **核对卖出盈亏**, or ask **L1 这笔卖出赚了多少？**. Milo looks for a matching closure first. For a mainland stock held in CNY that remains open, Milo can also calculate net proceeds, allocated cost, realized profit or loss, and the remaining shares and cost immediately after the sale. Follow up with **分摊成本呢** to stay on that trade.

An open position requires a complete transaction history for the selected period and closing snapshots for the day before it starts and the day it ends. In a comparison, Milo uses only the period containing the sale. It explains any missing evidence, ambiguous order of same-day trades or mismatch with the closing unit cost. See the [validation notes](docs/DEVELOPMENT.zh-CN.md#单笔卖出验收--2026-12-28).

Ask **11月30日到12月4日的清仓记录** to find positions by closing date. Choose a reference such as `D1` to review the entire holding period.

Ask **所选月交易流水** to return to the selected month and use a reference such as `#1-3` for details. **最近一笔卖出** looks up the most recent sale. In the closing month, ask **清仓复盘** or **最近一次清仓** and choose a reference such as `C1-1` if several records match. The `#` and `C` references in date-range details follow the account order of the original monthly report.

Sync every month from opening to closing, including months outside the requested dates. Older reports may require a fresh sync to include the number of closures. After a report changes, return to the original month selection and repeat the query for fresh references. In a holding-period review, ask **T3 这笔卖出后还剩多少股？** about a numbered trade or **完整复盘** to return to the full list.

The ledger may combine several round trips in one row for a stock. Ask **清仓复盘** and then **第2次清仓** to find the second round trip in chronological order. Ask **这次一共赚了多少** for its result. Trade numbers run continuously across the row. **最近一次清仓** opens the last round trip, and **完整复盘** returns to the full list.

Choose **对比最近3次清仓** on a closing timeline to compare the last three round trips in the same security and account. Ask for two to six, counting back from the selected closing date. The comparison stops at a gap in the monthly records. It shows holding days, changes in position size, and reconciled fees and net profit. Expand **查看各次清仓的流水编号与备注** for original notes. Select `K1` for the newest round trip, open a trade such as `T1` on the original timeline, then choose **返回清仓比较** to return.

For ordinary long stock trades, Milo traces the shares from each opening purchase to the sale that brings the balance back to zero. The number of closures must match the ledger. If the sequence is ambiguous or the count differs, Milo keeps the grouped record intact. With a verified quantity history, Milo can still show share movements when the currency is unknown. It calculates the cost of each sale using a fee-inclusive moving average and shows per-cycle fees and profit only when the currency is known and both totals reconcile with the ledger.

## Data and privacy

- Your computer stores the portfolio, conversation, OAuth grant and model settings. Docker uses the `postgres_data`, `ledger_auth` and `model_settings` volumes. The native Agent defaults to `~/.milo/model/deepseek.json`, a plaintext file with mode `0600`. Protect the host and backups.
- Tonghuashun handles authorization and supplies the holdings over MCP. Revoking access on [its AI connections page](https://tzzb.10jqka.com.cn/pc/index.html#/mcpConnect) leaves your local snapshot in place.
- Reviews run on the host. Date ranges, closed positions and related sales can use other months already synced for the requested period. Milo never fetches missing months automatically. Position reviews also use local Tonghuashun holdings snapshots and exclude CSV holdings. The host keeps monthly records, revisions and imported notes separate from CSV uploads. Review turns stay out of the DeepSeek context. Revoking access leaves existing records on the host.
- Saved mandates trigger scheduled checks of SMIC’s website or the US SEC. Opening or refreshing the holdings filing view reads local records only. Your rationale and assessments stay on the host. Updating holdings leaves existing mandates in place.
- Your saved goals, horizon, risk preference and principles stay on the host. Recognized memory commands stay out of the transcript and DeepSeek requests. Matching is rule-based, so unrecognized wording in holdings chat may reach DeepSeek. Enter sensitive details directly in **个人记忆**. Clearing memory removes the current goal, horizon, risk preference and principles only. Existing mandates, rationales, assessments, conversations and backups remain intact.
- DeepSeek receives authenticated requests for model discovery and verification. In holdings mode it can receive your question, recent holdings turns, and tool results including instrument names, symbols, quantities, market values, currencies, weights and timestamps. The tool identifies accounts by number. Portfolio calculations run locally. Keep credentials and personal identifiers out of questions.

Before upgrading, [back up the entire database and test the migration on a copy](docs/BACKUP-RESTORE.zh-CN.md) (guide in Chinese). Keep the original database, configuration and matching app version together. Reload open tabs after the upgrade. Compose runs migrations automatically. Existing records remain in the database and the holdings chat has its own history. Replacing a CSV snapshot requires confirmation. Existing `DEEPSEEK_API_KEY` and `DEEPSEEK_MODEL` values are used until a model is saved in the UI. The public [v0.1.0 archive](https://github.com/liuxzzz/Milo/releases/tag/v0.1.0) has an older interface.

## Architecture

Next.js and assistant-ui serve a single responsive conversation. Web manages authorization, MCP import and PostgreSQL persistence. It authenticates calls to the persistent Mastra Agent service. Holdings mode reads one consistent snapshot per turn. Local reviews run without a model call and check each relevant monthly revision on follow-up. [Architecture](docs/ADR-001-MASTRA.zh-CN.md) · [Web components](apps/web/README.md) · [Development notes](docs/DEVELOPMENT.zh-CN.md)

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

To work on the [public product site](apps/website/README.md) alone, install dependencies, run `pnpm dev:site`, and open [127.0.0.1:3001](http://127.0.0.1:3001). Run `pnpm build:site` to export the static site to `apps/website/out/`. Neither command requires the database or Agent service.

## On your phone

Install Tailscale on the host and phone, sign in with the same account, and connect both devices. On the host, run one of the following commands. Use `3330` in place of `3000` for the trial archive, or substitute your configured Web port.

| Private HTTPS port | Command on the host |
| --- | --- |
| 443 (default) | `tailscale serve --bg http://127.0.0.1:3000` |
| 8443 (example) | `tailscale serve --bg --https=8443 http://127.0.0.1:3000` |

In the host’s local `.env`, set `MILO_MOBILE_ORIGIN` to the HTTPS origin printed by Serve, for example `https://your-host.your-tailnet.ts.net:8443`, without a trailing slash. Set `MILO_MOBILE_OWNER` to your Tailscale login. For a source build, run `docker compose up -d web` in the repository root to apply the settings. For the trial archive, run its `./Start-Milo.command` again. For a native install, restart the Web process.

Open that HTTPS address on the connected phone and add it to the home screen. Keep the Web listener on loopback. Configure your model and authorize the ledger on the host first. Keep the host online for mobile chat. [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve)

## Build the Apple Silicon trial archive

A [clean install](#try-milo-on-an-apple-silicon-mac) generates a service token and database password and can choose a free port when a default is busy. In `trial.json`, `productVersion` comes from the root `package.json` in the target commit. The separate `version` field identifies the manifest format. Use the matching packager and launcher to verify the archive.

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

See the [development guide (Chinese)](docs/DEVELOPMENT.zh-CN.md) for service configuration, migrations and verification limits. Earlier [local portfolio review](docs/LOCAL-REVIEW.zh-CN.md) and [investment mandate](docs/MILO-PERSONAL-AGENT.zh-CN.md) code and [evaluations](evals/README.md) remain available for developers. The homepage supports Tonghuashun holdings chat, [holdings allocation](docs/DEVELOPMENT.zh-CN.md#持仓分布验收--2026-12-27), [filing history by mandate](docs/DEVELOPMENT.zh-CN.md#持仓财报), a [profit and loss calendar](docs/DEVELOPMENT.zh-CN.md#盈亏日历验收--2026-12-27), [return curves and maximum drawdown](docs/DEVELOPMENT.zh-CN.md#收益曲线与最大回撤验收--2026-12-27), [transaction timelines](docs/DEVELOPMENT.zh-CN.md#交易时间线验收--2026-12-27), date-range attribution, comparisons across two or more periods, transaction lookup by period, changes in stock positions, remaining cost and closed-position reviews.

## License

Milo is licensed under the GNU Affero General Public License, version 3 only (`AGPL-3.0-only`). If you modify Milo and let users interact with your version over a network, you must offer those users access to its corresponding source code. See the [full license](LICENSE) and [third-party notices](apps/web/THIRD_PARTY_NOTICES.md).
