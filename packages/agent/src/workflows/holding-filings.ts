import {
  type ChatResponse,
  chatResponseSchema,
  type HoldingFilingQuery,
  type HoldingFilingRecords,
  type HoldingFilings,
  holdingFilingPageSize,
  type IssuerKey,
  issuerKeySchema,
  type LedgerAccountList,
  type ReviewScope,
} from "@milo/contracts";
import {
  buildAllocation,
  type HoldingIssuerReport,
  holdingIssuers,
  namedIssuer,
} from "@milo/domain";
import { reviewAllocation } from "./allocation-review.js";

type Scope = Extract<ReviewScope, { kind: "holding-filings" }>;
type Origin = Extract<ReviewScope, { kind: "allocation" }>;
export interface FilingTools {
  read: (query: HoldingFilingQuery) => Promise<HoldingFilingRecords | null>;
  secConfigured: boolean;
}

const overview =
  /^(?:返回|回到)?(?:我的?)?(?:全部|所有|当前|最新)?(?:组合|持仓|持股|股票)(?:里|中|的)?(?:哪些(?:公司|股票)?有|有哪些(?:公司|股票)?|有没有)?(?:新|最新|的)?(?:财报|披露|公告|跟踪委托)(?:更新|列表|情况|了)?$/u;
const reference =
  /^(?<type>[FH])(?<number>[1-9]\d{0,6})(?:的)?(?:最新)?(?:财报|披露|公告|(?:投资|持有)理由|(?:跟踪)?委托|详情|跟踪情况)?$/iu;
const specific =
  /^(?<name>.+?)(?:的)?(?:最新)?(?:财报|披露|公告|(?:投资|持有)理由|(?:跟踪)?委托|跟踪情况)$/u;
const myReason = /^(?:我的?)?(?:投资|持有)理由$/u;
const relative =
  /^(?:它|这只(?:股票)?|这家(?:公司)?|该公司|这项持仓|这笔持仓)$/u;
const reportWords =
  /财报|披露|公告|(?:投资|持有)理由|(?:跟踪)?委托|跟踪情况|(?:^|[^a-z])F\d/iu;
const refresh = /^(?:刷新|重新查看)(?:本机)?(?:财报|披露|公告)$/u;
const archiveWords =
  /(?:历史|往期|过往|历次|历期|此前|之前|以前)的?(?:财报|披露|公告)|(?:财报|披露|公告)历史/u;
const archivePrefix =
  /(?:第?(?<number>[1-9]\d{0,6}|[一二三四五六七八九十])(?:项|个|条)(?:跟踪)?委托|委托(?<index>[1-9]\d{0,6})|(?:这项|当前|该)委托)的?/u;
const archiveRequest = new RegExp(
  `^(?:${archivePrefix.source})?(?:${archiveWords.source})(?:记录|列表)?$`,
  "u"
);
const refreshArchive = /^(?:刷新|重新查看)历史(?:财报|披露|公告)$/u;
const returnList = /^(?:返回|回到)(?:跟踪)?委托列表$/u;
const back = /^返回(?:持仓)?分布图?$/u;
const next = /^下(?:一)?页$/u;
const previous = /^上(?:一)?页$/u;
const prefix = /^(?:请|帮我)?(?:打开|看看|查看|查一下|看一下|显示|只看|看)?/u;
const suffix = /[呢吗吧啊了。?！!]+$/u;
const spaces = /\s+/gu;
const guide =
  "请问「持仓财报」查看能关联的公司，或选一只持仓后问「这只股票的财报」。";
const changed =
  "持仓或公司清单已更新，请重新查询「持仓财报」或「持仓分布」，再按新编号选择。";
const choose = "请先查看「持仓财报」，再从公司列表选一个 F 编号。";
const sourceNote =
  "同花顺当前持仓 · 仅显示本机已收录的披露，每项委托按披露日期取最新一份。";
const archiveNote =
  "仅显示这项委托在本机已收录的披露，按披露日期从新到旧排列。历史结果保留收录时的核对内容。";
const unavailable = "本机跟踪记录暂时无法核对，请稍后重新查询。";
const listChanged = "委托列表已更新，请问「刷新财报」重新查看首页。";
const archiveChanged = "已收录的披露有变化，请问「刷新历史披露」重新查看。";
const chooseMandate = "请按本页显示的委托编号选择一项，再查看它的历史披露。";
const oldPage = "这页没有保存委托编号，请先问「刷新财报」，再选择委托。";
const firstPage = "已经是第一页。";
const lastPage = "已是最后一页。";

interface Selection {
  archive?: HoldingFilingQuery["archive"];
  company?: IssuerKey | undefined;
  offset?: number | undefined;
  origin?: Origin | undefined;
  paging?: boolean;
  prior?: Scope | undefined;
  returning?: boolean;
  selected?: number | undefined;
}

function archiveSelection(q: string, prior: Scope): Selection | string {
  if (!prior.selected) {
    return choose;
  }
  if (!prior.pageIds) {
    return oldPage;
  }
  const { archive, pageIds, offset, selected, origin } = prior;
  const current = { prior, selected, origin, offset };
  if (returnList.test(q)) {
    return { ...current, returning: true };
  }
  if (refreshArchive.test(q)) {
    return archive
      ? { ...current, archive: { number: archive.number, offset: 0 } }
      : "请先选中一项委托的历史披露。";
  }
  const match = archiveRequest.exec(q);
  if (!match) {
    return "请先选定持仓公司，再按该公司委托列表中的编号查看历史披露。";
  }
  const raw = match.groups?.number ?? match.groups?.index;
  const only = offset === 0 && pageIds.length === 1 ? 1 : undefined;
  const number = raw
    ? Number(raw) || "零一二三四五六七八九十".indexOf(raw)
    : (archive?.number ?? only);
  if (archive && number !== archive.number) {
    return "请先问「返回委托列表」，再选择其他委托。";
  }
  if (!(number && pageIds[number - offset - 1])) {
    return pageIds.length ? chooseMandate : "这家公司还没有委托。";
  }
  return { ...current, archive: { number, offset: 0 } };
}

function byHolding(
  allocation: Origin | undefined,
  rank?: number
): Selection | string {
  if (!(allocation && rank)) {
    return "请先查看持仓分布，再按本页 H 编号查询财报。";
  }
  return { origin: { ...allocation, selected: rank } };
}
function followUp(q: string, prior: Scope): Selection | string | undefined {
  if (archiveWords.test(q) || returnList.test(q)) {
    return archiveSelection(q, prior);
  }
  const { selected, origin, archive } = prior;
  const current = { prior, selected, origin };
  if (refresh.test(q)) {
    return current;
  }
  if (!(next.test(q) || previous.test(q))) {
    return;
  }
  if (!selected) {
    return choose;
  }
  if (!prior.pageIds) {
    return oldPage;
  }
  const offset =
    (archive?.offset ?? prior.offset) +
    (next.test(q) ? holdingFilingPageSize : -holdingFilingPageSize);
  if (offset < 0) {
    return firstPage;
  }
  return {
    ...current,
    offset: archive ? prior.offset : offset,
    ...(archive && { archive: { number: archive.number, offset } }),
    paging: true,
  };
}

function selection(
  q: string,
  scope: ReviewScope | undefined
): Selection | string | undefined {
  const prior = scope?.kind === "holding-filings" ? scope : undefined;
  const allocation = scope?.kind === "allocation" ? scope : prior?.origin;
  if (overview.test(q)) {
    return {};
  }
  if (!prior && (archiveWords.test(q) || returnList.test(q))) {
    return choose;
  }
  if (prior) {
    const follow = followUp(q, prior);
    if (follow !== undefined) {
      return follow;
    }
  }
  const code = reference.exec(q)?.groups;
  if (code) {
    const selected = Number(code.number);
    if (code.type?.toUpperCase() === "F") {
      return !prior?.origin && prior?.issuers[selected - 1]
        ? { prior, selected }
        : choose;
    }
    if (reportWords.test(q)) {
      return byHolding(allocation, selected);
    }
    return;
  }
  return companySelection(q, prior, allocation);
}
function companySelection(
  q: string,
  prior: Scope | undefined,
  allocation: Origin | undefined
): Selection | string | undefined {
  const name = myReason.test(q) ? "该公司" : specific.exec(q)?.groups?.name;
  if (name) {
    if (relative.test(name)) {
      if (prior) {
        return prior.selected
          ? { prior, selected: prior.selected, origin: prior.origin }
          : choose;
      }
      return byHolding(allocation, allocation?.selected);
    }
    const issuer = namedIssuer(name);
    return issuer
      ? { company: issuer }
      : `无法唯一对应当前持仓的披露公司。${guide}`;
  }
  if (reportWords.test(q)) {
    return guide;
  }
}

function same(a: IssuerKey, b: IssuerKey | undefined) {
  return a.source === b?.source && a.issuerId === b.issuerId;
}

// A failed company lookup must not leave “this company” pointing at a
// different issuer. Preserve the visible list for a corrected F or H number.
function withoutSelection(
  scope: ReviewScope | undefined
): ReviewScope | undefined {
  if (scope?.kind === "holding-filings" && !scope.origin) {
    return {
      kind: scope.kind,
      importedAt: scope.importedAt,
      issuers: scope.issuers,
      offset: 0,
    };
  }
  const chart = scope?.kind === "holding-filings" ? scope.origin : scope;
  if (chart?.kind === "allocation") {
    return { ...chart, selected: undefined };
  }
}
function resolveHoldings(snapshot: LedgerAccountList, origin?: Origin) {
  if (!origin) {
    return holdingIssuers(snapshot);
  }
  const { selected, account, currency, offset } = origin;
  if (!selected) {
    return;
  }
  const { allocationChart: chart } = buildAllocation(snapshot, {
    account,
    currency,
    offset,
  });
  if (!chart?.items.some((r) => r.rank === selected)) {
    return;
  }
  return holdingIssuers(snapshot, { chart, rank: selected });
}

function queryFor(
  report: HoldingIssuerReport,
  importedAt: string,
  pick: Selection
): HoldingFilingQuery | string {
  const issuers = report.matches.map(({ issuer: { source, issuerId } }) =>
    issuerKeySchema.parse({ source, issuerId })
  );
  const { prior, company, origin, offset = 0 } = pick;
  if (
    prior &&
    (prior.issuers.length !== issuers.length ||
      issuers.some((issuer, i) => !same(issuer, prior.issuers[i])))
  ) {
    return changed;
  }
  let { selected } = pick;
  if (company) {
    selected = issuers.findIndex((k) => same(k, company)) + 1;
    if (!selected) {
      return `当前快照没有能与这家公司核对的股票持仓。${guide}`;
    }
  } else if (origin && issuers.length === 1) {
    selected = 1;
  }
  return {
    importedAt,
    issuers,
    selected,
    offset,
    ...(pick.archive && { archive: pick.archive }),
  };
}

function archiveIssue(
  requested: NonNullable<HoldingFilingQuery["archive"]>,
  { prior, paging }: Selection,
  { summaries, detail, archive }: HoldingFilingRecords
): string | undefined {
  const company = prior?.selected && summaries[prior.selected - 1];
  if (!(company && prior.pageIds) || detail) {
    return unavailable;
  }
  const count = company.active + company.paused + company.stopped;
  if (
    prior.pageIds.length !==
    Math.min(count - prior.offset, holdingFilingPageSize)
  ) {
    return listChanged;
  }
  if (!archive) {
    return prior.archive ? listChanged : "这项委托尚未收录披露。";
  }
  const id = prior.pageIds[requested.number - prior.offset - 1];
  if (requested.number !== archive.number || id !== archive.mandateId) {
    return listChanged;
  }
  if (requested.offset !== archive.offset) {
    return unavailable;
  }
  if (
    paging &&
    (prior.archive?.first !== archive.first ||
      prior.archive.total !== archive.total)
  ) {
    return archiveChanged;
  }
  if (archive.offset >= archive.total) {
    return lastPage;
  }
}

function pageIssue(
  query: HoldingFilingQuery,
  pick: Selection,
  rows: HoldingFilingRecords
): string | undefined {
  const { issuers, offset } = query;
  const { summaries, detail, head } = rows;
  const { paging, prior, returning } = pick;
  if (
    summaries.length !== issuers.length ||
    summaries.some((s, i) => !same(s.issuer, issuers[i]))
  ) {
    return unavailable;
  }
  if ((paging || returning || query.archive) && prior?.head !== head) {
    return listChanged;
  }
  if (query.archive) {
    return archiveIssue(query.archive, pick, rows);
  }
  if (rows.archive || (detail?.offset ?? 0) !== offset) {
    return unavailable;
  }
  if (
    returning &&
    prior?.pageIds &&
    (prior.pageIds.length !== detail?.records.length ||
      prior.pageIds.some((id, i) => id !== detail?.records[i]?.id))
  ) {
    return listChanged;
  }
  if (offset && offset >= (detail?.total ?? 0)) {
    return lastPage;
  }
}

function position({
  number,
  mandateId,
  offset,
  total,
  first,
}: NonNullable<HoldingFilings["archive"]>) {
  return { number, mandateId, offset, total, first };
}

function compose(
  report: HoldingIssuerReport,
  query: HoldingFilingQuery,
  pick: Selection,
  rows: HoldingFilingRecords,
  secConfigured: boolean
): ChatResponse {
  const issue = pageIssue(query, pick, rows);
  if (issue) {
    return { text: issue, review: pick.prior };
  }
  const { summaries, detail, head, archive } = rows;
  const { issuers, selected, importedAt, offset } = query;
  const { origin, prior } = pick;
  const { matches, funds, incomplete, unmatched } = report;
  const items = matches.map(({ count, symbols }, i) => ({
    ...summaries[i],
    count,
    symbols,
  }));
  const holdingFilings = {
    importedAt,
    rank: origin?.selected,
    items,
    selected,
    unmatched,
    funds,
    incomplete,
    secConfigured,
    detail,
    archive,
  };
  const note = archive ? archiveNote : sourceNote;
  const response = chatResponseSchema.safeParse({
    holdingFilings,
    review: {
      kind: "holding-filings",
      importedAt,
      issuers,
      selected,
      origin,
      offset,
      head,
      pageIds: archive ? prior?.pageIds : detail?.records.map((r) => r.id),
      archive: archive && position(archive),
    },
    text: items.length
      ? note
      : "没有能自动关联披露公司的股票。仅核对同花顺股票持仓，基金、未确认的代码和冲突记录不会自动匹配。",
  });
  return response.success
    ? response.data
    : { text: unavailable, review: prior };
}

export async function reviewHoldingFilings(
  snapshot: LedgerAccountList | undefined,
  question: string,
  scope: ReviewScope | undefined,
  tools: FilingTools | undefined,
  signal: AbortSignal
): Promise<ChatResponse | undefined> {
  const q = question
    .normalize("NFKC")
    .replace(spaces, "")
    .replace(prefix, "")
    .replace(suffix, "");
  if (scope?.kind === "holding-filings" && back.test(q)) {
    return reviewAllocation(
      snapshot,
      scope.origin ? "返回分布" : "持仓分布",
      scope.origin
    );
  }
  const pick = selection(q, scope);
  if (!pick) {
    return;
  }
  if (typeof pick === "string") {
    const keep =
      next.test(q) ||
      previous.test(q) ||
      returnList.test(q) ||
      refreshArchive.test(q) ||
      archiveRequest.test(q);
    return { text: pick, review: keep ? scope : withoutSelection(scope) };
  }
  if (!snapshot?.importedAt || snapshot.source !== "ths") {
    return {
      text: "请先同步同花顺持仓。仅有本机 CSV 时无法自动关联披露公司。",
    };
  }
  if (
    (pick.origin && pick.origin.importedAt !== snapshot.importedAt) ||
    (pick.prior && pick.prior.importedAt !== snapshot.importedAt)
  ) {
    return { text: changed };
  }
  const report = resolveHoldings(snapshot, pick.origin);
  if (!report) {
    return {
      text: "请使用持仓分布当前页显示的 H 编号。",
      review: withoutSelection(scope),
    };
  }
  const query = queryFor(report, snapshot.importedAt, pick);
  if (typeof query === "string") {
    return { text: query };
  }
  if (!tools) {
    return { text: unavailable };
  }
  const rows = query.issuers.length
    ? await tools.read(query)
    : { summaries: [] };
  signal.throwIfAborted();
  return rows
    ? compose(report, query, pick, rows, tools.secConfigured)
    : { text: changed };
}
