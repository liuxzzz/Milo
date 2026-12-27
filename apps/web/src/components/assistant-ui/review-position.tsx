"use client";

import type { ReviewPositionChart } from "@milo/contracts";
import type { Decimal } from "@milo/domain";
import { ChevronRight } from "lucide-react";
import { type MouseEvent, useCallback, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  type PositionAction,
  type PositionData,
  type PositionItem,
  type PositionScales,
  positionBar,
  positionNumber,
  positionQuestions,
  positionScales,
  signedQuantity,
  tradeMix,
} from "./position-ui";

type Ask = PositionAction["ask"] | undefined;
const titles = {
  list: "仓位变化图",
  detail: "个股仓位变化",
  comparison: "两期仓位变化",
};
const disclosure =
  "text-muted-foreground hover:text-foreground focus-visible:outline-ring min-h-11 cursor-pointer rounded-sm py-3 focus-visible:outline-2 focus-visible:outline-offset-2";

function Dates({ start, end }: Pick<PositionItem, "start" | "end">) {
  return (
    <span className="text-muted-foreground font-mono text-xs">
      <time dateTime={start}>{start}</time>
      {start !== end && (
        <>
          {" "}
          至 <time dateTime={end}>{end}</time>
        </>
      )}
    </span>
  );
}

function Security({ item, ask }: { item: PositionItem; ask: Ask }) {
  const { ref, account, label, symbol } = item;
  const choose = useCallback(() => ref && ask?.(ref), [ref, ask]);
  const content = (
    <>
      {ref !== undefined && (
        <span className="bg-secondary rounded-sm px-1.5 font-mono text-xs">
          {ref}
        </span>
      )}
      <bdi className="min-w-0 font-medium">{label}</bdi>
      <bdi className="text-muted-foreground min-w-0 font-mono text-xs">
        {symbol}
      </bdi>
      <span className="text-muted-foreground text-xs">账户 {account}</span>
    </>
  );
  const style = "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm";
  return ref && ask ? (
    <Button
      className={cn(
        style,
        "h-auto min-h-11 w-full justify-start px-0 text-left font-normal wrap-anywhere whitespace-normal has-[>svg]:px-0"
      )}
      onClick={choose}
      type="button"
      variant="ghost"
    >
      {content}
      <ChevronRight aria-hidden className="ml-auto size-3" />
      <span className="sr-only">查看仓位详情</span>
    </Button>
  ) : (
    <div className={style}>{content}</div>
  );
}

function ChangeBar({
  label,
  value,
  scale,
}: {
  label: string;
  value: string;
  scale: Decimal;
}) {
  const bar = positionBar(value, scale);
  return (
    <div className="grid min-w-0 grid-cols-[5em_minmax(0,1fr)_min(31%,8rem)] items-center gap-x-2 py-0.5">
      <dt>{label}</dt>
      <dd className="contents">
        <span aria-hidden className="bg-secondary relative h-2">
          <span
            className={cn(
              "absolute inset-y-0",
              bar.negative
                ? "bg-muted-foreground right-1/2"
                : "bg-success left-1/2"
            )}
            style={{ width: bar.width }}
          />
          <span className="bg-foreground/75 absolute -inset-y-1 left-1/2 w-px" />
        </span>
        <span className="min-w-0 text-right font-mono">
          {positionNumber(value, true)}
        </span>
      </dd>
    </div>
  );
}

function ListSummary({ data, scale }: { data: PositionData; scale: Decimal }) {
  const { opening, closing, weightChange, trades, net } = data;
  if (
    weightChange === null ||
    !opening?.weightPercent ||
    !closing?.weightPercent
  ) {
    return (
      <>
        <Trades data={data} scale={null} />
        <p className="text-muted-foreground text-xs">仓位变化未核实</p>
      </>
    );
  }
  return (
    <>
      <p className="flex flex-wrap items-baseline justify-between gap-x-2">
        <span className="font-mono">
          {positionNumber(opening.weightPercent)}% →{" "}
          {positionNumber(closing.weightPercent)}%
        </span>
        <span className="text-muted-foreground text-xs">
          流水 {trades} 笔 · 净买卖{" "}
          <bdi className="font-mono">{signedQuantity(net)}</bdi>
        </span>
      </p>
      <dl>
        <ChangeBar label="变化百分点" scale={scale} value={weightChange} />
      </dl>
    </>
  );
}

function Trades({
  data,
  scale,
}: {
  data: PositionData;
  scale: Decimal | null;
}) {
  const { bought, sold, net, trades } = data;
  const mix = !scale && data.weightChange === null ? tradeMix(data) : null;
  const split = scale && bought !== null && sold !== null && scale.gt(0);
  return (
    <div className="space-y-1.5">
      <p className="flex flex-wrap items-baseline justify-between gap-x-2">
        <span className="text-muted-foreground">
          流水 {trades} 笔 ·{" "}
          {data.reconciled ? "持仓数量已核对" : "持仓数量未核实"}
        </span>
        <span className="font-medium">
          净买卖 <bdi className="font-mono">{signedQuantity(net)}</bdi>
        </span>
      </p>
      <p className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-x-2">
        <span className="min-w-0">
          卖出 <bdi className="font-mono">{sold ?? "未核实"}</bdi>
        </span>
        {split === true && (
          <span className="text-muted-foreground font-mono text-xs">0</span>
        )}
        <span className="col-start-3 min-w-0 text-right">
          买入 <bdi className="font-mono">{bought ?? "未核实"}</bdi>
        </span>
      </p>
      {split === true && (
        <div aria-hidden className="bg-secondary relative h-2">
          <span
            className="bg-muted-foreground absolute inset-y-0 right-1/2"
            style={{ width: positionBar(sold, scale).width }}
          />
          <span
            className="bg-success absolute inset-y-0 left-1/2"
            style={{ width: positionBar(bought, scale).width }}
          />
          <span className="bg-foreground/75 absolute -inset-y-1 left-1/2 w-px" />
        </div>
      )}
      {mix !== null && (
        <div aria-hidden className="bg-muted-foreground flex h-2 justify-end">
          <span className="bg-success" style={{ width: mix }} />
        </div>
      )}
    </div>
  );
}

function pointAmount(raw: string | null, currency: string | null) {
  return raw === null
    ? "未提供"
    : `${positionNumber(raw)} ${currency ?? "币种未知"}`;
}

function Point({
  label,
  point,
}: {
  label: string;
  point: PositionData["opening"];
}) {
  if (!point) {
    return <p>{label}持仓未核实</p>;
  }
  const {
    quantity,
    currency,
    marketValue,
    accountCurrency,
    totalAsset,
    weightPercent,
  } = point;
  return (
    <div className="min-w-0 space-y-1">
      <p className="font-medium">
        {label} ·{" "}
        {weightPercent === null
          ? "占比未核实"
          : `${positionNumber(weightPercent)}%`}
      </p>
      <p>
        数量 <bdi className="font-mono">{quantity ?? "未提供"}</bdi>
      </p>
      <p>
        市值{" "}
        <bdi className="font-mono">{pointAmount(marketValue, currency)}</bdi>
      </p>
      <p>
        账户总资产{" "}
        <bdi className="font-mono">
          {pointAmount(totalAsset, accountCurrency)}
        </bdi>
      </p>
    </div>
  );
}

function Effects({
  data,
  scales,
}: {
  data: PositionData;
  scales: PositionScales;
}) {
  const { weightChange, weightEffects, valuation, closing } = data;
  const currency = closing?.currency;
  const money = currency ? scales.money.get(currency) : undefined;
  return (
    <>
      {weightChange === null ? (
        <p className="text-muted-foreground text-xs">仓位变化未核实</p>
      ) : (
        <div>
          <p className="text-muted-foreground mb-1 text-xs">
            仓位变化 · 百分点
          </p>
          <dl>
            <ChangeBar
              label="合计"
              scale={scales.weight}
              value={weightChange}
            />
            {weightEffects !== null && scales.quantity !== null && (
              <>
                <ChangeBar
                  label="数量影响"
                  scale={scales.weight}
                  value={weightEffects.quantityEffect}
                />
                <ChangeBar
                  label="单位市值"
                  scale={scales.weight}
                  value={weightEffects.unitValueEffect}
                />
                <ChangeBar
                  label="总资产分母"
                  scale={scales.weight}
                  value={weightEffects.assetEffect}
                />
              </>
            )}
          </dl>
        </div>
      )}
      {valuation !== null && money !== undefined && (
        <div>
          <p className="text-muted-foreground mb-1 text-xs">
            市值变化 · {currency} · 含买卖影响，非投资收益
          </p>
          <dl>
            <ChangeBar label="合计" scale={money} value={valuation.change} />
            <ChangeBar
              label="数量影响"
              scale={money}
              value={valuation.quantityEffect}
            />
            <ChangeBar
              label="单位市值"
              scale={money}
              value={valuation.unitValueEffect}
            />
          </dl>
        </div>
      )}
    </>
  );
}

function Evidence({ data }: { data: PositionData }) {
  const { steps, trades } = data;
  return (
    <>
      <div className="bg-secondary/60 grid gap-3 rounded-md p-3 @md:grid-cols-2">
        <Point label="期初" point={data.opening} />
        <Point label="期末" point={data.closing} />
      </div>
      {steps.length > 0 && (
        <details>
          <summary className={disclosure}>
            已核对的持仓变化 ·{" "}
            {steps.length < trades
              ? `仅列前 ${steps.length} 笔，共 ${trades} 笔`
              : `${steps.length} 笔`}
          </summary>
          <ol className="divide-y">
            {steps.map(({ date, action, before, after }) => (
              <li className="flex flex-wrap gap-x-3 py-1.5" key={date}>
                <time className="font-mono" dateTime={date}>
                  {date}
                </time>
                <span>{action}</span>
                <bdi className="ml-auto min-w-0 font-mono">
                  {before} → {after}
                </bdi>
              </li>
            ))}
          </ol>
        </details>
      )}
    </>
  );
}

function ComparisonSummary({ items }: Pick<ReviewPositionChart, "items">) {
  return (
    <dl className="bg-secondary/60 grid grid-cols-2 divide-x rounded-md py-2 text-xs @xl:hidden">
      {items.map(({ start, data }, i) => (
        <div className="min-w-0 space-y-1 px-2" key={start}>
          <dt className="text-muted-foreground">{i === 0 ? "前期" : "后期"}</dt>
          <dd className="font-medium">
            {data?.weightChange
              ? `${positionNumber(data.weightChange, true)} 个百分点`
              : "仓位变化未核实"}
          </dd>
          {data !== null && <dd>净买卖 {signedQuantity(data.net)}</dd>}
        </div>
      ))}
    </dl>
  );
}

function PositionHeader({
  chart,
  ask,
}: {
  chart: ReviewPositionChart;
  ask: Ask;
}) {
  const { items, kind, offset, count } = chart;
  const [first] = items;
  const security = items.find((item) => item.label !== "名称未提供") ?? first;
  const run = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => ask?.(event.currentTarget.value),
    [ask]
  );
  const weighted = items.some(({ data }) => data && data.weightChange !== null);
  const unverified = items.some(({ data }) => data && !data.reconciled);
  const money = kind !== "list" && items.some(({ data }) => data?.valuation);
  const mix =
    kind === "list" &&
    items.some(
      ({ data }) => data && data.weightChange === null && tradeMix(data)
    );
  return (
    <figcaption className="space-y-2 pb-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className="text-sm font-medium">{titles[kind]}</span>
        {first !== undefined && kind !== "comparison" && (
          <Dates end={first.end} start={first.start} />
        )}
      </div>
      {kind === "list" && (
        <p className="text-muted-foreground text-xs">
          第 {offset + 1}–{offset + items.length} 项，共 {count} 项。
          {ask !== undefined && "选一只股票核对详情。"}
        </p>
      )}
      {kind !== "list" && security !== undefined && (
        <Security ask={undefined} item={security} />
      )}
      {kind === "comparison" && <ComparisonSummary items={items} />}
      {ask !== undefined && (
        <div className="flex flex-wrap gap-1.5 empty:hidden">
          {positionQuestions(chart).map((question) => (
            <Button
              className="h-auto min-h-11 min-w-0 px-2 text-[13px] font-normal whitespace-normal"
              key={question}
              onClick={run}
              type="button"
              value={question}
              variant="secondary"
            >
              {question}
            </Button>
          ))}
        </div>
      )}
      <div className="text-muted-foreground text-xs leading-5 empty:hidden">
        {weighted === true && (
          <p>仓位按持仓市值除以当时的同币种账户总资产计算。</p>
        )}
        {(weighted === true || money === true) && (
          <p>变化条以中线为 0，向左减少，向右增加。</p>
        )}
        {unverified === true && (
          <p>持仓数量未核实时，不能仅凭净买卖判断加减仓。</p>
        )}
        {mix === true && (
          <p>仓位变化未核实时，色条仅表示本股买卖数量构成，左卖右买。</p>
        )}
        {kind === "comparison" && items.every(({ data }) => data !== null) && (
          <p>
            两期买卖数量共用刻度。{money === true && "市值变化按币种分别比较。"}
          </p>
        )}
      </div>
    </figcaption>
  );
}

export function ReviewPosition({
  chart,
  ask,
}: {
  chart: ReviewPositionChart;
  ask: Ask;
}) {
  const scales = positionScales(chart);
  const active = ask !== undefined;
  const figure = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!active) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      const card = figure.current;
      if (card && card.getBoundingClientRect().top < 0) {
        card.scrollIntoView({ block: "start", behavior: "instant" });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [active]);
  return (
    <figure
      className="bg-sheet @container my-4 min-w-0 scroll-mt-3 rounded-xl border px-3 py-3 text-[13px] leading-5 wrap-anywhere tabular-nums sm:p-5"
      ref={figure}
    >
      <PositionHeader ask={ask} chart={chart} />
      <ol
        className={cn(
          "divide-y border-t",
          chart.kind === "comparison" &&
            "@xl:grid @xl:grid-cols-2 @xl:divide-x @xl:divide-y-0"
        )}
      >
        {chart.items.map((item, index) => (
          <li
            className={cn(
              "@container min-w-0 last:pb-0",
              chart.kind === "list" ? "space-y-1 py-1.5" : "space-y-3 py-3",
              chart.kind === "comparison" && "@xl:first:pr-4 @xl:last:pl-4"
            )}
            key={item.ref ?? item.start}
          >
            {chart.kind === "list" && <Security ask={ask} item={item} />}
            {chart.kind === "comparison" && (
              <p className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-medium">
                  {index === 0 ? "前期" : "后期"}
                </span>
                <Dates end={item.end} start={item.start} />
              </p>
            )}
            {item.issue !== undefined && <p>{item.issue}</p>}
            {item.data !== null && chart.kind === "list" && (
              <ListSummary data={item.data} scale={scales.weight} />
            )}
            {item.data !== null && chart.kind !== "list" && (
              <>
                <Trades data={item.data} scale={scales.quantity} />
                <Effects data={item.data} scales={scales} />
                <Evidence data={item.data} />
              </>
            )}
          </li>
        ))}
      </ol>
    </figure>
  );
}
