"use client";

import type { PeriodicDigest, PeriodicEdition } from "@milo/contracts";
import { ArrowUpRight } from "lucide-react";
import { type MouseEvent, useCallback } from "react";
import { Button } from "@/components/ui/button";
import {
  followUp,
  periodicTime,
  planLabels,
  reviewTopics,
} from "./periodic-ui";

type Account = PeriodicDigest["accounts"][number];
type Habits = NonNullable<PeriodicDigest["habits"]>;
export interface PeriodicLinks {
  onReview?: ((month: string, question: string) => void) | undefined;
  onSync?: ((month: string) => void) | undefined;
}

export function EditionTitle({ item }: { item: PeriodicEdition }) {
  return (
    <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
      <span className="font-medium">{planLabels[item.cadence]}</span>
      <span className="text-muted-foreground font-mono text-xs">
        <time dateTime={item.start}>{item.start}</time>
        {item.start !== item.end && (
          <>
            {" "}
            至 <time dateTime={item.end}>{item.end}</time>
          </>
        )}
      </span>
    </span>
  );
}

function AccountDetails({ account }: { account: Account }) {
  const {
    number,
    kind,
    currency,
    profit,
    days,
    difference,
    reconciled,
    gain,
    loss,
    note,
  } = account;
  return (
    <details className="py-1">
      <summary className="focus-visible:outline-ring min-h-11 cursor-pointer rounded-md py-2 text-sm leading-6 focus-visible:outline-2">
        <span>
          {kind === "stock" ? "股票" : "基金"}账户 {number}
        </span>
        <span className="ml-3 font-mono">
          {profit ?? "盈亏未核实"} {currency ?? "币种未知"}
        </span>
      </summary>
      <div className="text-muted-foreground space-y-1 pb-2 text-[13px] leading-5">
        <p>
          有 {days} 天盈亏记录 ·{" "}
          {reconciled ? "品种小计与账户盈亏一致" : "未核对一致"}
        </p>
        {difference !== null && (
          <p>
            账户盈亏与品种小计的差额{" "}
            <bdi className="font-mono">{difference}</bdi>
          </p>
        )}
        {gain !== null && (
          <p>
            贡献最多　<bdi>{gain.label}</bdi>　
            <bdi className="text-foreground font-mono">{gain.amount}</bdi>
          </p>
        )}
        {loss !== null && (
          <p>
            拖累最多　<bdi>{loss.label}</bdi>　
            <bdi className="text-foreground font-mono">{loss.amount}</bdi>
          </p>
        )}
        {note.length > 0 && <p>{note}</p>}
      </div>
    </details>
  );
}

function HabitSummary({ habits }: { habits: Habits }) {
  const {
    buys,
    sells,
    activeDays,
    peak,
    repeated,
    both,
    excluded,
    checked,
    skipped,
    deviations,
    examples,
  } = habits;
  return (
    <div className="space-y-1.5 text-[13px] leading-5">
      <p>
        买 {buys} 笔，卖 {sells} 笔，分布在 {activeDays} 天。
        {peak !== null && (
          <>
            单日最多 {peak.count} 笔（{peak.date}）。
          </>
        )}
      </p>
      <p>
        反复交易 {repeated} 组，同日双向 {both} 组。
        {excluded > 0 && <>另有 {excluded} 条流水未计入。</>}
      </p>
      <p>
        核对了 {checked} 条原则，跳过 {skipped} 条。
        {checked > 0 && <>发现 {deviations} 组偏差。</>}
      </p>
      {examples.length > 0 && (
        <div className="bg-secondary rounded-lg p-3">
          <p className="text-muted-foreground mb-1 text-xs">
            部分偏差记录 · 按生成时的原则回看
          </p>
          <ul className="space-y-1">
            {examples.map((example) => (
              <li key={example.number}>
                <span className="mr-2 font-mono">M{example.number}</span>
                <time dateTime={example.date}>{example.date}</time>
                {example.kind === "both" ? (
                  <>
                    　账户 {example.account} 同一证券同日既买又卖，共{" "}
                    {example.count} 笔。
                  </>
                ) : (
                  <>
                    　全部账户 {example.count} 笔，
                    {example.kind === "month" ? "每月" : "每日"}上限{" "}
                    {example.limit} 笔。
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Digest({ report }: { report: PeriodicDigest }) {
  return (
    <>
      <section>
        <h4 className="font-medium">账户盈亏</h4>
        <p className="text-muted-foreground mt-1 text-xs leading-5">
          账户按期末月份编号。展开核对品种贡献和原月报账户。
        </p>
        <div className="mt-1 divide-y border-y">
          {report.accounts.map((account) => (
            <AccountDetails account={account} key={account.number} />
          ))}
        </div>
      </section>
      <section>
        <h4 className="mb-2 font-medium">操作习惯与原则偏差</h4>
        {report.habits ? (
          <HabitSummary habits={report.habits} />
        ) : (
          <p>本期无法汇总交易习惯。</p>
        )}
      </section>
      <section className="space-y-2 text-[13px] leading-5">
        <h4 className="text-sm font-medium">月报来源与核对说明</h4>
        {report.sources.map((source) => (
          <p key={source.month}>
            {source.month} 月报 · 截至{" "}
            <time dateTime={source.through}>{source.through}</time>
            <span className="text-muted-foreground block">
              同步于{" "}
              <time dateTime={source.importedAt}>
                {periodicTime(source.importedAt)}
              </time>
            </span>
          </p>
        ))}
        {report.warnings.map((warning) => (
          <p className="text-muted-foreground" key={warning}>
            {warning}
          </p>
        ))}
      </section>
    </>
  );
}

function Missing({
  months,
  onSync,
}: Pick<PeriodicLinks, "onSync"> & { months: string[] }) {
  const open = useCallback(
    (event: MouseEvent<HTMLButtonElement>) =>
      onSync?.(event.currentTarget.value),
    [onSync]
  );
  return (
    <section className="space-y-2">
      <h4 className="font-medium">待补同步</h4>
      <p className="text-muted-foreground leading-6">
        以下月份的记录没有覆盖完整区间。请在「本机复盘」手动同步，主机会再检查本期数据。
        {onSync === undefined &&
          "首次连接同花顺请在主机上完成。可单独同步月报，无需先导入持仓。"}
      </p>
      {months.map((month) => (
        <div
          className="flex flex-wrap items-center justify-between gap-x-2 border-t pt-2"
          key={month}
        >
          <time className="font-mono" dateTime={month}>
            {month}
          </time>
          {onSync !== undefined && (
            <Button
              aria-label={`打开 ${month} 月报同步`}
              className="min-h-11"
              onClick={open}
              type="button"
              value={month}
              variant="secondary"
            >
              打开月报同步
              <ArrowUpRight aria-hidden />
            </Button>
          )}
        </div>
      ))}
    </section>
  );
}

export function PeriodicReport({
  item,
  onBack,
  onRead,
  onReview,
  onSync,
}: PeriodicLinks & {
  item: PeriodicEdition;
  onBack: () => void;
  onRead: (item: PeriodicEdition) => void;
}) {
  const read = useCallback(() => onRead(item), [item, onRead]);
  const review = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      const request = followUp(item, event.currentTarget.value);
      if (request) {
        onReview?.(request.month, request.question);
      }
    },
    [item, onReview]
  );
  return (
    <article className="min-w-0 space-y-4 text-sm wrap-anywhere tabular-nums">
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <Button
          className="min-h-11 px-2"
          onClick={onBack}
          type="button"
          variant="ghost"
        >
          返回列表
        </Button>
        {item.readAt ? (
          <span className="text-muted-foreground text-[13px]">已读</span>
        ) : (
          <Button
            className="min-h-11"
            onClick={read}
            type="button"
            variant="secondary"
          >
            标记已读
          </Button>
        )}
      </div>
      <div>
        <h3>
          <EditionTitle item={item} />
        </h3>
        <p className="text-muted-foreground mt-1 text-xs">
          更新于{" "}
          <time dateTime={item.updatedAt}>{periodicTime(item.updatedAt)}</time>
          （北京时间）
        </p>
      </div>
      {item.body.kind === "missing" ? (
        <Missing months={item.body.months} onSync={onSync} />
      ) : (
        <>
          <Digest report={item.body.report} />
          {onReview !== undefined && (
            <section className="border-t pt-3">
              <h4 className="font-medium">在本机复盘中继续查</h4>
              <p className="text-muted-foreground my-2 text-[13px] leading-5">
                按{item.cadence === "daily" ? "当天" : "这个区间"}
                的最新本机记录和原则重新提问，结果可能与本期报告不同。
              </p>
              <div className="flex flex-wrap gap-2">
                {reviewTopics.map((topic) => (
                  <Button
                    className="min-h-11 px-2 text-[13px]"
                    key={topic}
                    onClick={review}
                    type="button"
                    value={topic}
                    variant="secondary"
                  >
                    {topic}
                  </Button>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </article>
  );
}
