import {
  type ChatResponse,
  type HoldTerms,
  holdTermsSchema,
  parseHoldQuestion,
  type ReviewScope,
  type ReviewTimeline,
  type StoredThsMonth,
  selectedTradeRef,
} from "@milo/contracts";
import {
  checkHoldSale,
  isHoldScenarioRequest,
  simulateThsHold,
} from "@milo/domain";
import { securityIn } from "./review-query.js";
import { monthSource, renderThsList } from "./ths-review.js";

type Scope = Extract<ReviewScope, { kind: "ths" }>;
type Row = ReviewTimeline["items"][number];
interface Query {
  currency?: string | undefined;
  ref: string;
  terms?: HoldTerms | undefined;
}

const pick =
  "请在「交易时间线」选定一笔股票卖出，再点「假如当时没卖」，填写估值日和假设单价。";
const invalid =
  "请只核对选中的一笔卖出，填写有效的估值日和假设单价。单价须大于 0，整数最多 12 位，小数最多 8 位。";
const topic =
  /^(?:请|帮我|试算|看看)?(?:我?(?:如果|假如|要是|假设))?我?(?:当时)?(?:这|那|该)?(?:一?笔)?(?:当时)?(?:没(?:有)?卖(?:出|掉)?|不卖|未卖|卖飞了?|卖早了?|一直持有|持有对照)(?:的话)?,?(?:呢|吗|会怎样|会怎么样|现在能多赚多少(?:钱)?|到现在|到今天)?[,。.?!]*$/u;
const named =
  /^(?:我?(?:如果|假如|要是|假设))?我?(?:当时)?(?:没(?:有)?卖(?:出|掉)?|不卖)(?<name>.+?)(?:,?现在能多?赚多少(?:钱)?|呢|会怎么样)?[。.?!]*$/u;
const mark =
  /^(?:(?:我?(?:如果|假如|要是|假设))?我?(?:当时)?(?:这笔)?(?:没(?:有)?卖(?:出|掉)?|不卖|未卖|一直持有|继续持有|持有对照),?)?(?:估值日|持有至|至|到|截至|按)?(?<date>\d{4}-\d{2}-\d{2})(?!\d),?(?:按|以|假设|估值)?(?:原币)?(?:股价|单价|每股|价格)?(?:为)?(?<price>\d+(?:\.\d+)?)(?<currency>元|[A-Z]{3})?(?:呢|算|计算|试算)?[。?!]*$/iu;
const change =
  /^(?:那|改成|换成|按|改为|假设单价|单价)(?<price>\d+(?:\.\d+)?)(?<currency>元|[A-Z]{3})?(?:呢|算|试算)?[。?!]*$/iu;

const splitNumber = /\d\s+[.\d]|\.\s+\d/u;

function namedTimeline(
  text: string,
  data: StoredThsMonth
): ChatResponse | undefined {
  const name = named.exec(text)?.groups?.name;
  if (!name) {
    return;
  }
  const { symbol, ambiguous, text: rest } = securityIn(name, data.accounts);
  if (!symbol || ambiguous || rest.trim()) {
    return;
  }
  return chooseSale(data, symbol);
}

function chooseSale(data: StoredThsMonth, symbol?: string) {
  const result = renderThsList(data, {
    kind: "ths",
    view: "trades",
    month: data.month,
    revision: data.revision,
    symbol,
    asset: "stock",
    offset: 0,
  });
  return {
    ...result,
    text: `${pick}\n\n${result.text}\n\n${monthSource(data)}`,
  };
}

// Parse the entire request. A new ticker, account, number or extra condition
// must never be discarded in order to reuse the previous fill.
export function holdQuery(
  q: string,
  data: StoredThsMonth,
  prior?: Scope
): Query | ChatResponse | undefined {
  const normalized = q.normalize("NFKC");
  const text = normalized.replaceAll(/\s+/gu, "");
  const saved = prior?.hold;
  const revised = saved?.terms && change.exec(text)?.groups;
  const fields = mark.exec(text)?.groups;
  if (!(isHoldScenarioRequest(text) || (saved && fields) || revised)) {
    return;
  }
  if (splitNumber.test(normalized)) {
    return { text: invalid };
  }
  const ref = prior && selectedTradeRef(prior);
  const form = parseHoldQuestion(q);
  if (form) {
    return ref === form.ref ? form : { text: pick };
  }
  if (topic.test(text)) {
    return repeatOrSelect(data, prior);
  }
  const details = revised ?? fields;
  if (!details) {
    return namedTimeline(text, data) ?? { text: ref ? invalid : pick };
  }
  if (!ref) {
    return { text: pick };
  }
  return pricedQuery(ref, details, revised ? saved?.terms?.date : fields?.date);
}

function repeatOrSelect(
  data: StoredThsMonth,
  prior?: Scope
): Query | ChatResponse {
  if (!prior) {
    return chooseSale(data);
  }
  const ref = selectedTradeRef(prior);
  return ref ? { ref, terms: prior.hold?.terms } : { text: pick };
}

function pricedQuery(
  ref: string,
  details: Record<string, string>,
  date: string | undefined
): Query | ChatResponse {
  const parsed = holdTermsSchema.safeParse({
    date,
    price: details.price,
  });
  return parsed.success
    ? { ref, terms: parsed.data, currency: details.currency }
    : { text: invalid };
}

type Estimate = Exclude<ReturnType<typeof simulateThsHold>, string>;
function money(value: Estimate["cash"]) {
  return value.toFixed(Math.max(2, value.decimalPlaces()));
}

function describe(row: Row, terms: HoldTerms, result: Estimate) {
  const { cash, marketValue, difference } = result;
  const unit = row.currency ?? "原币单位";
  const direction = difference.isZero()
    ? "与卖出净额相同"
    : `比卖出净额${difference.gt(0) ? "多" : "少"} ${money(difference.abs())} ${unit}`;
  return [
    `**假如当时没卖 · ${row.ref}**\n\n按你给出的 ${terms.date} 假设单价，继续持有的市值${direction}。`,
    `假设市值 ${money(marketValue)} ${unit} = ${row.quantity} × ${terms.price}。\n\n卖出净额 ${money(cash)} ${unit} = ${row.quantity} × ${row.price} − 费用 ${row.fee}。`,
    !row.currency &&
      "原账户目录未注明币种。仅假设单价与该笔交易使用同一币种，未换汇。",
    "仅对照这笔卖出的数量与净额，未计后续买卖、分红、送转拆股、现金收益与再次卖出费用。差额不代表实际盈亏。",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function holdAnswer(
  answer: ChatResponse,
  query: Query,
  previous?: Scope
): ChatResponse {
  const { review, timeline } = answer;
  const row = timeline?.items.find((r) => r.ref === query.ref);
  if (
    !(
      review?.kind === "ths" &&
      row &&
      timeline?.selected === query.ref &&
      selectedTradeRef(review) === query.ref
    )
  ) {
    return answer;
  }
  const saved = previous?.hold;
  if (
    saved &&
    (row.date !== saved.soldOn ||
      row.account !== saved.account ||
      row.ref !== saved.ref)
  ) {
    return { text: pick };
  }
  const { ref, terms, currency } = query;
  if (
    currency &&
    (currency === "元" ? "CNY" : currency.toUpperCase()) !== row.currency
  ) {
    return {
      ...answer,
      text: `请按原流水币种提供单价，无法核实跨币种试算。\n\n${answer.text}`,
    };
  }
  let summary = pick;
  if (terms) {
    const result = simulateThsHold(row, terms);
    if (typeof result === "string") {
      return { ...answer, text: `${result}\n\n${answer.text}` };
    }
    summary = describe(row, terms, result);
  } else {
    const check = checkHoldSale(row);
    if (typeof check === "string") {
      return { ...answer, text: `${check}\n\n${answer.text}` };
    }
  }
  return {
    ...answer,
    review: {
      ...review,
      hold: { ref, account: row.account, soldOn: row.date, terms },
    },
    text: `${summary}\n\n${answer.text}`,
  };
}
