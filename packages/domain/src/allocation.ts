import {
  type AllocationChart,
  allocationPageSize,
  type LedgerAccountList,
} from "@milo/contracts";
import { Decimal } from "decimal.js";
import {
  analyzePortfolio,
  type PortfolioAdjustment,
  type PortfolioReport,
  simulatePortfolio,
} from "./portfolio.js";

interface Query {
  account?: number | undefined;
  currency?: string | undefined;
  offset?: number | undefined;
  scenario?: PortfolioAdjustment | undefined;
  selected?: number | undefined;
}
type Item = AllocationChart["items"][number];
type Position = Omit<Item, "rank">;
const currencyCode = /^[A-Z]{3}$/u;
const surrogate = /\p{Cs}/gu;
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d{1,3})?$/iu;
const date =
  /^\d{4}[-/]?\d{2}[-/]?\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/u;
const importedDate = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "short",
  timeStyle: "medium",
  timeZone: "Asia/Shanghai",
});
const unsafe = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}`<>[\]*|\\]/gu;
const sensitive =
  /(?:https?:|www\.|@|sk-|api[-_ ]?key|bearer\s|secret|password|token|账号|账户|密码|密钥|令牌|\d{9,}|[\w-]{32,})/iu;

export function labelsFor(snapshot: LedgerAccountList) {
  const privateValues = snapshot.accounts.flatMap(({ externalId, name }) => {
    const id = externalId.slice(externalId.indexOf(":") + 1);
    return [externalId, name, ...(id.length >= 4 ? [id] : [])]
      .map((value) => value.replace(unsafe, "").trim().toUpperCase())
      .filter(Boolean);
  });
  return (value: string | null) => {
    const clean = value?.replace(unsafe, "").trim();
    if (!clean || sensitive.test(clean)) {
      return null;
    }
    const upper = clean.toUpperCase();
    if (
      privateValues.some((part) =>
        part.length > 1 ? upper.includes(part) : upper === part
      )
    ) {
      return null;
    }
    return clean.slice(0, 160).replace(surrogate, "�");
  };
}

function amount(value: string | null) {
  return value && value.length <= 80 && decimal.test(value)
    ? new Decimal(value).toString()
    : null;
}

// A missing holding currency cannot be inferred from the account or another
// lot. Keep its source row ordinal, even if the same ticker appears twice.
export function scopedHoldings(snapshot: LedgerAccountList, account?: number) {
  const unknown: Position[] = [];
  const byAccount: NonNullable<AllocationChart["byAccount"]> = [];
  const accounts = snapshot.accounts.flatMap((book, index) => {
    if (account !== undefined && index + 1 !== account) {
      return [];
    }
    const before = unknown.length;
    const holdings = book.holdings.map((row) => {
      const code = row.currency?.trim().toUpperCase();
      if (code && currencyCode.test(code)) {
        return { ...row, currency: code };
      }
      if (book.holdingsImported) {
        const marketValue = amount(row.marketValue);
        unknown.push({
          account: index + 1,
          fund: book.externalId.startsWith("fund:"),
          name: row.name,
          symbol: row.symbol,
          marketValue: marketValue?.startsWith("-") ? null : marketValue,
          quantity: amount(row.quantity),
          weightPercent: null,
        });
      }
      return { ...row, currency: null };
    });
    if (unknown.length > before) {
      byAccount.push({ account: index + 1, count: unknown.length - before });
    }
    return [{ ...book, holdings }];
  });
  const report = analyzePortfolio({ ...snapshot, accounts });
  const currencies = report.groups.map((group) => group.currency).sort();
  if (unknown.length) {
    currencies.push("unknown");
  }
  return { report, currencies, unknown, byAccount };
}

function page(
  positions: Position[],
  query: Query,
  snapshot: LedgerAccountList
) {
  const { selected } = query;
  const count = positions.length;
  if (
    selected !== undefined &&
    (!Number.isSafeInteger(selected) || selected < 1 || selected > count)
  ) {
    return `这组持仓的编号为 H1 至 H${count}，请核对编号。`;
  }
  const offset =
    selected === undefined
      ? (query.offset ?? 0)
      : Math.floor((selected - 1) / allocationPageSize) * allocationPageSize;
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset % allocationPageSize ||
    offset >= count
  ) {
    return `这组持仓共有 ${Math.ceil(count / allocationPageSize)} 页，请核对页码。`;
  }
  const label = labelsFor(snapshot);
  const items = positions
    .slice(offset, offset + allocationPageSize)
    .map(
      (
        { account, fund, symbol, name, marketValue, quantity, weightPercent },
        i
      ) => ({
        ...(account ? { account } : {}),
        rank: offset + i + 1,
        fund,
        symbol: label(symbol) ?? "已隐藏",
        name: label(name),
        marketValue,
        quantity,
        weightPercent,
      })
    );
  return { items, offset, count };
}

function source(report: PortfolioReport, importedAt: string) {
  const title = report.source === "csv" ? "本地 CSV" : "同花顺投资账本";
  const times = report.sourceTimes
    .slice(0, 3)
    .map((value) => (value && date.test(value) ? value : "未知"));
  const note = report.sourceTimes.length > 1 ? "。账户数据时点不完全一致" : "";
  return `${title} · ${importedDate.format(new Date(importedAt))}（北京时间）导入，账本数据时点 ${times.join("、")}${report.sourceTimes.length > 3 ? "等" : ""}${note}。`;
}

function summary(chart: AllocationChart) {
  const { total, count, largestPercent, topThreePercent } = chart;
  if (chart.currency === "unknown") {
    return "账本缺少持仓币种，图中按账户统计持仓条数。同码记录分别列出，不计算总额和占比。";
  }
  if (total === null) {
    return "持仓明细或市值不完整，无法核实同币种持仓总市值，暂不计算总额和占比。";
  }
  if (total === "0") {
    return "同币种持仓总市值为 0，无法计算占比。";
  }
  const leaders =
    count > 1 ? `，前 ${Math.min(3, count)} 项合计占 ${topThreePercent}%` : "";
  return `占比按所选范围内的同币种持仓总市值 ${total} ${chart.currency} 计算，不含未列出的现金。最大持仓占 ${largestPercent}%${leaders}。`;
}

function describe(item: Item) {
  const { account, name, symbol, fund, quantity, marketValue, weightPercent } =
    item;
  const title = name && name !== symbol ? `${name} ${symbol}` : symbol;
  const owner = account ? `账户 ${account} · ` : "";
  const units = `数量 ${quantity ?? "未知"}，`;
  const weight = weightPercent === null ? "" : `，占比 ${weightPercent}%`;
  return `H${item.rank} · ${owner}${fund ? "基金" : "股票"} \`${title}\`　${units}市值 ${marketValue ?? "未知"}${weight}`;
}

function simulate(
  chart: AllocationChart,
  report: PortfolioReport,
  request: PortfolioAdjustment
) {
  const { currency, selected } = chart;
  const row = chart.items.find((item) => item.rank === selected);
  if (!(row && selected)) {
    return "请用持仓分布图中的 H 编号指定试算对象，例如「把 H1 调到 10%」。";
  }
  if (currency === "unknown") {
    return "该持仓的币种未知，无法试算。请核对持仓币种并重新导入。";
  }
  if (row.symbol === "已隐藏") {
    return "该持仓代码已隐藏，无法核实试算对象。请核对持仓快照。";
  }
  const result = simulatePortfolio(report, {
    ...request,
    currency,
    selected,
    instrument: row.symbol,
  });
  if (result.error !== null) {
    return result.error;
  }
  const { targetPercent, targetValue, delta, cash, topThreeAfter } = result;
  return { targetPercent, targetValue, delta, cash, topThreeAfter };
}

function scenarioText(chart: AllocationChart, row: Item) {
  const { scenario, currency, topThreePercent } = chart;
  if (!scenario) {
    return [];
  }
  const { targetPercent, targetValue, delta, cash, topThreeAfter } = scenario;
  const change = delta === "0" || delta.startsWith("-") ? delta : `+${delta}`;
  return [
    `**调仓试算 · H${row.rank}**　目标占比 ${targetPercent}%，目标市值 ${targetValue} ${currency}，市值变化 ${change} ${currency}。留存现金 ${cash} ${currency}。`,
    `按调整后的市值重新排序，前 ${Math.min(3, chart.count)} 项持仓合计占比 ${topThreePercent}% → ${topThreeAfter}%。`,
    "以当前同币种持仓总市值为固定基数。调低时差额留作现金，调高时按市值比例缩减其余同币种持仓。假设价格不变，不计税费、滑点和最小交易单位。仅作试算，不修改持仓，不下单。",
  ];
}

function response(
  chart: AllocationChart,
  report: PortfolioReport,
  request?: PortfolioAdjustment
) {
  if (request) {
    const scenario = simulate(chart, report, request);
    if (typeof scenario === "string") {
      return { text: scenario };
    }
    chart.scenario = scenario;
  }
  const {
    account,
    accountCount,
    currency,
    importedAt,
    count,
    items,
    selected,
  } = chart;
  const scope = account ? `账户 ${account}` : `全部 ${accountCount} 个账户`;
  const code = currency === "unknown" ? "币种未知" : currency;
  const lines = [
    `**持仓${selected ? "详情" : "分布"}** · ${scope} · ${code} · 共 ${count} 项`,
    summary(chart),
  ];
  if (currency !== "unknown") {
    lines.push(...report.warnings);
  }
  const row = items.find((item) => item.rank === selected);
  if (row) {
    lines.push(describe(row), ...scenarioText(chart, row));
  }
  lines.push(source(report, importedAt));
  return { allocationChart: chart, text: lines.join("\n\n") };
}

export function buildAllocation(
  snapshot: LedgerAccountList,
  query: Query = {}
): { text: string; allocationChart?: AllocationChart } {
  const { importedAt, accounts } = snapshot;
  const { account, selected } = query;
  if (!importedAt) {
    return { text: "本机还没有持仓快照。请先导入同花顺持仓或本地 CSV。" };
  }
  const accountCount = accounts.length;
  if (!accountCount) {
    return { text: "本次快照没有账户，无法查看持仓分布。" };
  }
  if (
    account !== undefined &&
    (!Number.isSafeInteger(account) || account < 1 || account > accountCount)
  ) {
    return { text: `账户序号范围为 1 至 ${accountCount}，请核对序号。` };
  }
  const { report, currencies, unknown, byAccount } = scopedHoldings(
    snapshot,
    account
  );
  if (!currencies.length) {
    return {
      text: [
        ...report.warnings,
        "所选范围内没有可展示的持仓。",
        source(report, importedAt),
      ].join("\n\n"),
    };
  }
  const currency =
    query.currency ?? (currencies.includes("CNY") ? "CNY" : currencies[0]);
  if (!(currency && currencies.includes(currency))) {
    return { text: "所选范围内没有该币种的持仓，请重新选择币种。" };
  }
  const group = report.groups.find((entry) => entry.currency === currency);
  const positions = group?.positions ?? unknown;
  const result = page(positions, query, snapshot);
  if (typeof result === "string") {
    return { text: result };
  }
  const allocationChart: AllocationChart = {
    importedAt,
    accountCount,
    ...(account ? { account } : {}),
    currency,
    currencies,
    count: result.count,
    ...(currency === "unknown" ? { byAccount } : {}),
    items: result.items,
    offset: result.offset,
    ...(selected ? { selected } : {}),
    total: group?.total ?? null,
    largestPercent: positions[0]?.weightPercent ?? null,
    topThreePercent: group?.topThreePercent ?? null,
  };
  return response(allocationChart, report, query.scenario);
}
