"use client";

import { type HoldingFilings, holdingFilingsSchema } from "@milo/contracts";
import { issuerName } from "@milo/domain";
import { ChevronRight } from "lucide-react";
import { type MouseEvent, useCallback, useEffect, useRef } from "react";
import { DecisionText } from "@/components/filing-decisions";
import { FilingEvidence } from "@/components/filing-evidence";
import { ThesisText } from "@/components/thesis-text";
import { Button } from "@/components/ui/button";
import type { AllocationAction } from "./allocation-ui";
import {
  archiveQuestion,
  type FilingArchive,
  type FilingCompany,
  type FilingDetail,
  filingQuestions,
} from "./holding-filings-ui";
import { HoldingMandateDialog } from "./holding-mandate-dialog";

type Ask = AllocationAction["ask"] | undefined;
const status = { active: "跟踪中", paused: "已暂停", stopped: "已结束" };
const time = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Shanghai",
});
const collectionTime = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium",
  timeStyle: "medium",
  timeZone: "Asia/Shanghai",
});

function Company({
  company,
  label,
  ask,
}: {
  company: FilingCompany;
  label: string;
  ask: Ask;
}) {
  const select = useCallback(() => ask?.(label), [ask, label]);
  const { active, paused, stopped, pending, count, symbols, latestOn } =
    company;
  const content = (
    <>
      <span className="flex w-full flex-wrap items-center gap-x-2 gap-y-1">
        <span className="bg-secondary rounded-sm px-1.5 font-mono text-xs">
          {label}
        </span>
        <span className="min-w-0 font-medium">
          {issuerName(company.issuer)}
        </span>
        {ask !== undefined && (
          <ChevronRight aria-hidden className="ml-auto size-3.5" />
        )}
      </span>
      <span className="text-muted-foreground text-xs leading-5">
        持仓 {count} 条 · <bdi className="font-mono">{symbols.join(" / ")}</bdi>
      </span>
      <span className="flex flex-wrap gap-x-3 text-[13px] leading-5">
        {active + paused + stopped === 0 ? (
          <span>尚无跟踪委托</span>
        ) : (
          <>
            <span>跟踪中 {active}</span>
            {paused > 0 && <span>已暂停 {paused}</span>}
            {stopped > 0 && <span>已结束 {stopped}</span>}
          </>
        )}
        {pending > 0 && (
          <span className="text-success font-medium">待判断 {pending} 项</span>
        )}
      </span>
      {latestOn !== null && (
        <span className="text-muted-foreground text-xs">
          最近收录的披露日期 <time dateTime={latestOn}>{latestOn}</time>
        </span>
      )}
    </>
  );
  const style =
    "flex h-auto w-full min-w-0 flex-col items-start gap-1 px-2 py-3 text-left text-sm font-normal wrap-anywhere whitespace-normal";
  return ask ? (
    <Button className={style} onClick={select} type="button" variant="ghost">
      {content}
      <span className="sr-only">查看公司财报</span>
    </Button>
  ) : (
    <div className={style}>{content}</div>
  );
}

function ScopeNote({ report }: { report: HoldingFilings }) {
  const { unmatched, funds, incomplete } = report;
  const notes = [
    unmatched ? `${unmatched} 条持仓未匹配披露公司` : "",
    funds ? `${funds} 条基金持仓未纳入` : "",
    incomplete ? `${incomplete} 个账户只有目录，未导入持仓` : "",
  ].filter(Boolean);
  return notes.length ? (
    <p className="text-muted-foreground text-[13px] leading-5">
      {notes.join("。")}。
    </p>
  ) : null;
}

function FilingReview({
  finding,
  collectedAt,
}: {
  finding: FilingArchive["entries"][number]["finding"];
  collectedAt?: string | null;
}) {
  return (
    <details className="bg-secondary/60 rounded-lg px-3 pb-2">
      <summary className="focus-visible:outline-ring min-h-11 cursor-pointer rounded-sm py-2 text-[13px] leading-6 focus-visible:outline-2">
        核对结果与原文 ·{" "}
        <time dateTime={finding.filedOn}>{finding.filedOn}</time> ·{" "}
        {finding.form} · <bdi>{finding.title}</bdi>
        {collectedAt !== undefined && (
          <span className="text-muted-foreground mt-1 block text-xs leading-5">
            {collectedAt === null ? (
              "收录时间未记录"
            ) : (
              <>
                收录于{" "}
                <time dateTime={collectedAt}>
                  {collectionTime.format(new Date(collectedAt))}
                </time>
                （北京时间）
              </>
            )}
            <span className="block">
              披露编号 <bdi className="font-mono">{finding.accession}</bdi>
            </span>
          </span>
        )}
      </summary>
      <FilingEvidence filing={{ ...finding, latestDecision: null }} />
      {collectedAt !== undefined && <Assessment finding={finding} />}
    </details>
  );
}

function Assessment({
  finding,
}: {
  finding: FilingArchive["entries"][number]["finding"];
}) {
  return (
    <div className="border-l-2 pl-3">
      <p className="text-muted-foreground text-xs leading-5">
        我对这份披露的判断
      </p>
      {finding.latestDecision ? (
        <DecisionText decision={finding.latestDecision} />
      ) : (
        <p className="text-[13px]">尚未记录判断。</p>
      )}
    </div>
  );
}

function RecordRow({
  record,
  number,
  ask,
}: {
  record: FilingDetail["records"][number];
  number: number;
  ask: Ask;
}) {
  const { question, finding, checkedAt, lastCheckFailed, cadence } = record;
  const open = useCallback(() => ask?.(archiveQuestion(number)), [ask, number]);
  return (
    <li className="space-y-2 py-3 last:pb-0">
      <div className="text-muted-foreground flex flex-wrap gap-x-3 text-xs leading-5">
        <span>第 {number} 项委托</span>
        <span>
          {status[record.status]} · {cadence === "daily" ? "每天" : "每周"}
        </span>
        {checkedAt !== null && (
          <span>
            上次成功检查{" "}
            <time dateTime={checkedAt}>{time.format(new Date(checkedAt))}</time>
            （北京时间）
          </span>
        )}
      </div>
      <h4 className="font-medium whitespace-pre-wrap">{question}</h4>
      {lastCheckFailed === true && (
        <p className="text-muted-foreground text-[13px]">
          最近一次检查失败，当前记录可能不完整。
        </p>
      )}
      {finding === null ? (
        <p className="text-muted-foreground text-[13px]">
          这项委托还没有收录披露。
        </p>
      ) : (
        <>
          <FilingReview finding={finding} />
          <Assessment finding={finding} />
          {ask !== undefined && (
            <Button
              aria-label={`查看历史披露（第 ${number} 项委托）`}
              className="min-h-11 text-[13px]"
              onClick={open}
              type="button"
              variant="outline"
            >
              查看历史披露
            </Button>
          )}
        </>
      )}
    </li>
  );
}

function Records({
  detail,
  ask,
  canOpenArchive,
}: {
  detail: FilingDetail;
  ask: Ask;
  canOpenArchive: boolean;
}) {
  const { total, offset, records, thesis } = detail;
  return (
    <div className="space-y-3 border-t pt-3">
      <section aria-label="我的持有理由">
        <h3 className="mb-1 font-medium">我的持有理由</h3>
        {thesis ? (
          <ThesisText thesis={thesis} />
        ) : (
          <p className="text-muted-foreground text-[13px]">
            尚未记录这家公司的持有理由。
          </p>
        )}
      </section>
      {total > 0 && (
        <section aria-label="委托与披露">
          <h3 className="mb-1 font-medium">
            第 {offset + 1}–{offset + records.length} 项委托，共 {total} 项
          </h3>
          <p className="text-muted-foreground text-xs">
            列表显示每项委托已收录的最新一份披露。
            {ask !== undefined &&
              !canOpenArchive &&
              records.some((r) => r.finding) &&
              "刷新财报后可查看历史披露。"}
          </p>
          <ol className="divide-y" start={offset + 1}>
            {records.map((record, index) => (
              <RecordRow
                ask={canOpenArchive ? ask : undefined}
                key={record.id}
                number={offset + index + 1}
                record={record}
              />
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

function Archive({ archive }: { archive: FilingArchive }) {
  const { number, question, offset, total, entries } = archive;
  return (
    <section aria-label="历史披露" className="space-y-2 border-t pt-3">
      <h3 className="font-medium">第 {number} 项委托的历史披露</h3>
      <p className="whitespace-pre-wrap">{question}</p>
      <p className="text-muted-foreground text-xs leading-5">
        第 {offset + 1}–{offset + entries.length} 份，共 {total} 份
      </p>
      <ol className="space-y-2" start={offset + 1}>
        {entries.map((entry) => (
          <li key={entry.finding.accession}>
            <FilingReview {...entry} />
          </li>
        ))}
      </ol>
    </section>
  );
}

function Report({
  report,
  ask,
  canOpenArchive,
}: {
  report: HoldingFilings;
  ask: Ask;
  canOpenArchive: boolean;
}) {
  const { selected, rank, items, importedAt, detail, archive } = report;
  const { navigation, companies } = filingQuestions(report);
  const chosen = selected ? items[selected - 1] : undefined;
  const run = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => ask?.(event.currentTarget.value),
    [ask]
  );
  const card = useRef<HTMLElement>(null);
  const active = ask !== undefined;
  useEffect(() => {
    if (!active) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      const start = card.current;
      if (start && start.getBoundingClientRect().top < 0) {
        start.scrollIntoView({ block: "start", behavior: "instant" });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [active]);
  return (
    <section
      aria-label="持仓财报"
      className="bg-sheet mt-4 min-w-0 scroll-mt-3 space-y-3 rounded-xl border p-3.5 text-sm leading-6 wrap-anywhere tabular-nums sm:p-5"
      ref={card}
    >
      <header>
        <h2 className="text-base font-medium">
          {rank === undefined ? "持仓财报" : `H${rank} 的财报`}
          {selected === undefined && (
            <span className="text-muted-foreground ml-2 text-[13px] font-normal">
              匹配 {items.length} 家公司
            </span>
          )}
        </h2>
        <p className="text-muted-foreground text-xs leading-5">
          持仓导入于{" "}
          <time dateTime={importedAt}>{time.format(new Date(importedAt))}</time>
          （北京时间）
        </p>
        {!active && (
          <p className="text-muted-foreground mt-1 text-xs">
            历史记录，仅反映当时的核对结果。
          </p>
        )}
      </header>
      <ScopeNote report={report} />
      {chosen !== undefined && (
        <Company
          ask={undefined}
          company={chosen}
          label={rank === undefined ? `F${selected}` : `H${rank}`}
        />
      )}
      {!archive && chosen?.issuer.source === "sec" && !report.secConfigured && (
        <p className="text-muted-foreground text-[13px] leading-5">
          本机尚未配置美国 SEC 检查。可以保存委托，配置完成后才能检查新披露。
        </p>
      )}
      {ask !== undefined && (
        <div className="flex flex-wrap items-center gap-1.5">
          {navigation.map((value) => (
            <Button
              className="min-h-11 px-2 text-[13px] font-normal"
              key={value}
              onClick={run}
              type="button"
              value={value}
              variant="secondary"
            >
              {value}
            </Button>
          ))}
          {chosen !== undefined && !archive && (
            <HoldingMandateDialog
              company={chosen}
              secConfigured={report.secConfigured}
            />
          )}
        </div>
      )}
      {items.length === 0 && (
        <p className="border-t pt-3">没有匹配到可跟踪披露的持仓公司。</p>
      )}
      {archive !== undefined && <Archive archive={archive} />}
      {detail !== undefined && (
        <Records ask={ask} canOpenArchive={canOpenArchive} detail={detail} />
      )}
      {!(detail || archive) && (
        <ol className="-mx-2 divide-y border-t empty:hidden">
          {items.map((company, i) => (
            <li key={`${company.issuer.source}:${company.issuer.issuerId}`}>
              <Company
                ask={ask}
                company={company}
                label={companies[i] ?? `F${i + 1}`}
              />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export function ReviewHoldingFilings({
  report,
  ask,
  canOpenArchive,
}: {
  report: unknown;
  ask: Ask;
  canOpenArchive: boolean;
}) {
  const parsed = holdingFilingsSchema.safeParse(report);
  return parsed.success ? (
    <Report ask={ask} canOpenArchive={canOpenArchive} report={parsed.data} />
  ) : null;
}
