"use client";

import type { InvestmentPreferences, ProfileCheck } from "@milo/contracts";
import { accountDrawdownLimit, holdingLimitPercent } from "@milo/domain";
import { Pencil, Trash2 } from "lucide-react";
import { useCallback } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { habitRuleHint } from "./habits-ui";
import {
  type MemoryEdit,
  memoryRules,
  type PreferenceKey,
  preferenceLabels,
  removePreference,
} from "./personal-memory";

const time = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  dateStyle: "medium",
  timeStyle: "short",
});

function LimitReport({ result }: { result: ProfileCheck }) {
  if (!result.importedAt) {
    return <p role="status">请先同步同花顺持仓，再核对这条原则。</p>;
  }
  if (!result.groups.length) {
    return <p role="status">当前快照没有可核对的持仓。</p>;
  }
  return (
    <div
      className="bg-secondary/60 mt-1 space-y-2 rounded-lg p-3 text-[13px] leading-5 tabular-nums"
      role="status"
    >
      <p>持仓上限 {result.limit}% · 全部账户</p>
      {result.groups.map(({ currency, status, total, over, largest }) => (
        <div className="border-t pt-2" key={currency}>
          <p className="flex flex-wrap gap-x-3 font-medium">
            <span>
              {currency === "unknown" ? "币种未知" : <bdi>{currency}</bdi>}
            </span>
            {largest ? (
              <span className={cn(status === "within" && "text-success")}>
                {status === "within"
                  ? "未超过上限"
                  : `${total} 项中有 ${over} 项超过上限`}
              </span>
            ) : (
              <span>无法核对</span>
            )}
          </p>
          {largest ? (
            <p>
              最大一项　<bdi>{largest.name ?? largest.symbol}</bdi> ·{" "}
              {largest.weightPercent}%
            </p>
          ) : (
            <p className="text-muted-foreground">
              请核实持仓是否完整、币种和市值是否可用，以及是否有重复记录。
            </p>
          )}
        </div>
      ))}
      <p className="text-muted-foreground">
        按同币种持仓总市值计算，不含现金。
        <br />
        持仓导入于{" "}
        <time dateTime={result.importedAt}>
          {time.format(new Date(result.importedAt))}
        </time>
        （北京时间）
      </p>
    </div>
  );
}

type Start = (edit: MemoryEdit) => void;

function RowActions({
  field = "horizon",
  number,
  value,
  start,
}: {
  field?: PreferenceKey;
  number?: number;
  value: string;
  start: Start;
}) {
  const edit = useCallback(
    () =>
      start(number ? { kind: "edit", number, value } : { kind: field, value }),
    [field, number, value, start]
  );
  const remove = useCallback(
    () => start(number ? { kind: "remove", number } : removePreference(field)),
    [field, number, start]
  );
  const label = number ? `原则 M${number}` : preferenceLabels[field];
  return (
    <div className="flex shrink-0">
      <Button
        aria-label={`修改${label}`}
        className="text-muted-foreground size-11"
        onClick={edit}
        size="icon"
        title="修改"
        type="button"
        variant="ghost"
      >
        <Pencil aria-hidden />
      </Button>
      <Button
        aria-label={`删除${label}`}
        className="text-muted-foreground hover:text-destructive size-11"
        onClick={remove}
        size="icon"
        title="删除"
        type="button"
        variant="ghost"
      >
        <Trash2 aria-hidden />
      </Button>
    </div>
  );
}

function Rule({
  number,
  value,
  start,
  check,
  result,
}: {
  number: number;
  value: string;
  start: Start;
  check: (number: number) => void;
  result: ProfileCheck | null;
}) {
  const compare = useCallback(() => check(number), [check, number]);
  const limit = holdingLimitPercent(value);
  const hint = habitRuleHint(value);
  return (
    <li className="py-2">
      <div className="flex items-start">
        <span className="text-muted-foreground mt-2.5 mr-2 font-mono text-xs leading-6">
          M{number}
        </span>
        <p
          className="min-w-0 flex-1 py-2.5 text-[15px] leading-6 wrap-anywhere whitespace-pre-wrap"
          dir="auto"
        >
          {value}
        </p>
        <RowActions number={number} start={start} value={value} />
      </div>
      {hint !== null && (
        <p className="text-muted-foreground pb-1 text-[13px] leading-5">
          {hint}
        </p>
      )}
      {limit !== null && (
        <Button
          aria-label={`用原则 M${number} 核对持仓`}
          className="min-h-11 px-3 text-[13px]"
          onClick={compare}
          type="button"
          variant="secondary"
        >
          {result ? "重新核对持仓" : "核对持仓"}
        </Button>
      )}
      {result !== null && <LimitReport result={result} />}
    </li>
  );
}

function PreferenceRow({
  field,
  value,
  start,
}: {
  field: PreferenceKey;
  value: string | undefined;
  start: Start;
}) {
  const label = preferenceLabels[field];
  const action = field === "horizon" ? "设置期限" : `设置${label}`;
  const set = useCallback(
    () => start({ kind: field, value: "" }),
    [field, start]
  );
  const limit = field === "riskPreference" ? accountDrawdownLimit(value) : null;
  return (
    <section aria-label={label} className="border-b pb-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">{label}</h3>
        {value ? (
          <RowActions field={field} start={start} value={value} />
        ) : (
          <Button
            className="min-h-11 px-2"
            onClick={set}
            type="button"
            variant="ghost"
          >
            {action}
          </Button>
        )}
      </div>
      <p
        className={cn(
          "min-w-0 text-[15px] leading-6 wrap-anywhere whitespace-pre-wrap",
          !value && "text-muted-foreground text-sm"
        )}
      >
        {value || "尚未设置"}
      </p>
      {limit !== null && (
        <p className="text-muted-foreground text-[13px] leading-5">
          可在「综合复盘」核对各账户的最大回撤。
        </p>
      )}
    </section>
  );
}

export function MemoryList({
  profile,
  start,
  check,
  result,
}: {
  profile: InvestmentPreferences | null;
  start: Start;
  check: (number: number) => void;
  result: ProfileCheck | null;
}) {
  const rules = memoryRules(profile).map((value, index) => ({
    value,
    number: index + 1,
  }));
  const add = useCallback(() => start({ kind: "add", value: "" }), [start]);
  const clear = useCallback(() => start({ kind: "clear" }), [start]);
  return (
    <div className="min-w-0 space-y-4">
      <PreferenceRow field="goal" start={start} value={profile?.goal} />
      <PreferenceRow field="horizon" start={start} value={profile?.horizon} />
      <PreferenceRow
        field="riskPreference"
        start={start}
        value={profile?.riskPreference}
      />
      <section aria-label="投资原则">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-medium">
            投资原则
            {rules.length > 0 && (
              <span className="text-muted-foreground ml-2 font-mono text-xs">
                {rules.length}
              </span>
            )}
          </h3>
          <Button className="min-h-11" onClick={add} type="button">
            新增原则
          </Button>
        </div>
        {rules.length ? (
          <ol className="divide-y">
            {rules.map(({ value, number }) => (
              <Rule
                check={check}
                key={number}
                number={number}
                result={result?.number === number ? result : null}
                start={start}
                value={value}
              />
            ))}
          </ol>
        ) : (
          <p className="text-muted-foreground mt-2 text-sm leading-6">
            还没有投资原则。试试「记住我优先看经营现金流」。
          </p>
        )}
      </section>
      <div className="text-muted-foreground space-y-1 rounded-lg border p-3 text-[13px] leading-5">
        {!rules.some(({ value }) => holdingLimitPercent(value)) && (
          <p>写下「单只持仓占比不超过 20%」，即可用最新快照核对这条上限。</p>
        )}
        <p>
          在「本机复盘」选好月份，点「查看操作习惯」，可按当前原则回看交易。例如「每日交易不超过3笔」「每月交易不超过10笔」或「同一证券同日不双向交易」。
        </p>
        <p>
          在财报委托中写「按我的投资原则核对」，Milo
          会参考可识别的研究指标。委托点名的指标优先。
        </p>
      </div>
      {profile !== null && (
        <Button
          className="text-destructive min-h-11 px-2"
          onClick={clear}
          type="button"
          variant="ghost"
        >
          清空个人记忆
        </Button>
      )}
    </div>
  );
}
