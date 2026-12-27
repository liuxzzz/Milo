import {
  type InvestmentPreferences,
  investmentPreferencesSchema,
  investmentRules,
} from "@milo/contracts";
import { habitRule } from "@milo/domain";

export { investmentRules as memoryRules } from "@milo/contracts";

type Profile = InvestmentPreferences | null;
type Plan = { profile: Profile } | { error: string };
export type MemoryEdit =
  | { kind: "horizon"; value: string }
  | { kind: "add"; value: string }
  | { kind: "edit"; number: number; value: string }
  | { kind: "remove"; number: number }
  | { kind: "clear-horizon" }
  | { kind: "clear" };

const lineBreak = /[\r\n\v\f\u0085\u2028\u2029]/u;
const spaces = /\s+/gu;
const horizonLimit = 240;
const criteriaLimit = 2000;

// Fold cosmetic differences for comparison only. Never renumber a legacy list
// by deduplicating it before a user selects the row they want to change.
function comparable(value: string) {
  return value.normalize("NFKC").trim().replace(spaces, " ");
}

function finish(horizon: string, criteria: string): Plan {
  if (!(horizon || criteria)) {
    return { profile: null };
  }
  if (criteria.length > criteriaLimit) {
    return { error: "投资原则合计最多 2000 字，含换行。" };
  }
  const parsed = investmentPreferencesSchema.safeParse({ horizon, criteria });
  return parsed.success
    ? { profile: parsed.data }
    : { error: "请检查投资期限和原则的内容。" };
}

function validateValue(value: string, horizon: boolean) {
  if (lineBreak.test(value)) {
    return "请一次填写一项，内容不能包含换行。";
  }
  const text = value.trim();
  if (!text || text.includes("\u0000")) {
    return horizon ? "请填写有效的投资期限。" : "请填写有效的投资原则。";
  }
  if (horizon && text.length > horizonLimit) {
    return "投资期限最多 240 字。";
  }
  if (!horizon && text.length > criteriaLimit) {
    return "投资原则合计最多 2000 字，含换行。";
  }
  return null;
}

function changeRule(
  profile: Profile,
  edit: Extract<MemoryEdit, { kind: "add" | "edit" | "remove" }>
): Plan {
  const rules = investmentRules(profile);
  const index = edit.kind === "add" ? rules.length : edit.number - 1;
  if (
    edit.kind !== "add" &&
    !(Number.isSafeInteger(edit.number) && index >= 0 && index < rules.length)
  ) {
    return { error: "找不到这条投资原则，请核对编号。" };
  }
  if (edit.kind === "remove") {
    rules.splice(index, 1);
  } else {
    const next = comparable(edit.value);
    if (rules[index] !== undefined && comparable(rules[index]) === next) {
      return { error: "这条投资原则没有变化。" };
    }
    if (rules.some((rule) => comparable(rule) === next)) {
      return { error: "已有相同的投资原则。" };
    }
    rules[index] = edit.value.trim();
  }
  return finish(profile?.horizon ?? "", rules.join("\n"));
}

export function planMemoryEdit(profile: Profile, edit: MemoryEdit): Plan {
  if (edit.kind === "clear") {
    return profile ? { profile: null } : { error: "个人记忆已为空。" };
  }
  if ("value" in edit) {
    const error = validateValue(edit.value, edit.kind === "horizon");
    if (error) {
      return { error };
    }
  }
  const horizon = profile?.horizon ?? "";
  if (edit.kind === "clear-horizon") {
    return horizon
      ? finish("", profile?.criteria ?? "")
      : { error: "还没有设置投资期限。" };
  }
  if (edit.kind === "horizon") {
    if (comparable(horizon) === comparable(edit.value)) {
      return { error: "投资期限没有变化。" };
    }
    return finish(edit.value.trim(), profile?.criteria ?? "");
  }
  return changeRule(profile, edit);
}

const polite = /^(?:请(?:你)?(?:帮我)?|帮我|麻烦(?:你)?(?:帮我)?)\s*/u;
const ending = /[。！!]$/u;
const question =
  /[?？]|(?:吗|么|呢|吧|嘛|对不对|好不好|行不行|可以不)$|是否|能否|可否|能不能|可不可以|要不要|该不该|是不是|有没有|怎么|怎样|如何|为什么|什么|哪些|哪个|多少|多久|几[年个月周天条]|请问/u;
const uncertain =
  /如果|假如|假设|假定|要是|万一|或许|也许|可能|比如|例如|先别|暂时|不用记|别记|不要记|不想记|不需要记|不是要|要不|或者|假使/u;
const clear = /^(?:清空|清除|删除)(?:我的?)?(?:全部|所有)?个人记忆$/u;
const clearHorizon = /^(?:清空|清除|删除|忘记)(?:我的?)?投资期限$/u;
const numbered =
  /^(?:(?<remove>忘记|删除|移除|删掉|清空)|把|将)?\s*(?:[mMｍＭ]\s*(?<id>[1-9１-９][\d０-９]*)|第\s*(?<ordinal>[1-9１-９][\d０-９]*|[一二三四五六七八九十])\s*条(?:投资)?原则)\s*(?<rest>.*)$/u;
const replace = /^(?:修改|改|调整)(?:为|成)\s*[:：]?\s*(?<value>.+)$/u;
const setHorizon =
  /^(?:把|将)?(?:我的?)?投资期限\s*(?:改为|改成|设为|设置为|调整为|修改为)\s*(?<value>.+)$/u;
const explicitHorizon =
  /^(?:我的?)?投资期限\s*(?:是|为|[:：])\s*(?<value>.+)$/u;
const remember = /^(?:记住|记下)\s*[:：，,]?\s*(?<value>.+)$/u;
const explicitRule =
  /^(?:我的?)?(?:投资原则|研究标准|原则)\s*(?:是|为|[:：，,])\s*(?<value>.+)$/u;
const addRule =
  /^(?:添加|新增)(?:一条)?(?:投资原则|研究标准|原则)\s*[:：]?\s*(?<value>.+)$/u;
const actionWords =
  /[;；。！!]|记住|记下|清空|清除|忘记|忘掉|删除|删掉|移除|新增|添加|修改|改成|改为|设为|设置为|调整为|撤销|取消|查询|查看|列出|投资期限|投资原则|个人记忆|第\s*\d+\s*条|然后|另外|顺便|再把|并(?:且)?(?:帮|查|买|卖|把|将)|[，,]\s*(?:再|并|还|期限|原则)/u;
const containsText = /[\p{L}\p{N}]/u;
const anotherReference = /(?<!\w)m\s*\d+(?!\w)/iu;
const vague =
  /^(?:这个|那个|这些|那些|这条|那条|它|同上|不变|照旧|之前的|上面的|刚才的|待定|随便|算了|不需要了?|不要了?|不用了?|改天再说|以上|如下|还没想好)$/u;
const subject =
  /持仓|仓位|单只|个股|股票|基金|分红|股息|回撤|营收|收入|利润|毛利率|现金流|负债|盈利|亏损|资产|估值|市盈率|市净率|安全边际|净值|ROE|ROIC|EPS/iu;
const condition =
  /关注|看重|先看|优先|偏好|只投|不买|避免|限制|控制|至少|最多|上限|下限|(?:不|不得|不能|不要)(?:超过|低于|高于|小于|大于)|保持|必须|[<>≤≥]/u;
const duration =
  /^(?:至少|大约|约|未来|预计|持有)?\s*(?:(?:[1-9]\d*|[一二三四五六七八九十百半两]+)(?:\s*年?\s*[-–—~～到至]\s*[1-9一二三四五六七八九十两][\d一二三四五六七八九十]*)?\s*(?:个?月|年|个?季度|天|周)(?:以上|左右|以内)?|(?:中?长期|中期|短期|永久)(?:持有)?|不限)$/u;
const digits = "一二三四五六七八九十";

function prefill(
  kind: "horizon" | "edit" | "add",
  raw: string,
  number?: number
): MemoryEdit | null {
  const value = raw.trim();
  if (
    validateValue(raw, kind === "horizon") ||
    !containsText.test(value) ||
    anotherReference.test(value.normalize("NFKC")) ||
    actionWords.test(value) ||
    vague.test(value)
  ) {
    return null;
  }
  if (kind === "edit") {
    return number === undefined ? null : { kind, number, value };
  }
  if (kind === "horizon" && !duration.test(value.normalize("NFKC"))) {
    return null;
  }
  return { kind, value };
}

function numberedEdit(
  groups: Record<string, string | undefined>
): MemoryEdit | null {
  const { id, ordinal, rest, remove } = groups;
  const raw = (id ?? ordinal ?? "").normalize("NFKC");
  const number = Number(raw) || digits.indexOf(raw) + 1;
  if (!Number.isSafeInteger(number) || number < 1) {
    return null;
  }
  if (remove) {
    return rest ? null : { kind: "remove", number };
  }
  const value = replace.exec(rest ?? "")?.groups?.value;
  return value ? prefill("edit", value, number) : null;
}

// This parser only prepares the confirmation form. Unknown phrasing stays
// unfilled, including questions and instructions with a second operation.
export function parseMemoryEdit(text: string): MemoryEdit | null {
  if (lineBreak.test(text)) {
    return null;
  }
  const command = text.trim().replace(polite, "").replace(ending, "").trim();
  if (!command || question.test(command) || uncertain.test(command)) {
    return null;
  }
  if (clear.test(command)) {
    return { kind: "clear" };
  }
  if (clearHorizon.test(command)) {
    return { kind: "clear-horizon" };
  }
  const numberedMatch = numbered.exec(command)?.groups;
  if (numberedMatch) {
    return numberedEdit(numberedMatch);
  }
  const bare = remember.exec(command)?.groups?.value ?? "";
  const horizon =
    explicitHorizon.exec(bare)?.groups?.value ??
    setHorizon.exec(command)?.groups?.value;
  if (horizon) {
    return prefill("horizon", horizon);
  }
  const rule =
    explicitRule.exec(bare)?.groups?.value ??
    addRule.exec(command)?.groups?.value;
  if (rule) {
    return prefill("add", rule);
  }
  return habitRule(bare) || (subject.test(bare) && condition.test(bare))
    ? prefill("add", bare)
    : null;
}
