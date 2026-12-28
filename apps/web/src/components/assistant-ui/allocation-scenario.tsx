"use client";

import type { AllocationChart } from "@milo/contracts";
import { Decimal } from "@milo/domain";
import {
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  type AllocationAction,
  scenarioLimit,
  scenarioQuestion,
} from "./allocation-ui";
import { holdingFilingQuestion } from "./holding-filings-ui";

type Ask = AllocationAction["ask"];
type Row = AllocationChart["items"][number];
type Scenario = NonNullable<AllocationChart["scenario"]>;

function ScenarioResult({
  chart,
  item,
  result,
}: {
  chart: AllocationChart;
  item: Row;
  result: Scenario;
}) {
  const { targetPercent, targetValue, topThreeAfter, cash, delta } = result;
  const move = new Decimal(delta).cmp(0);
  const change = move > 0 ? `+${delta}` : delta;
  const funding =
    move > 0
      ? "加仓资金由其余同币种持仓按市值比例转出。"
      : "减仓所得留作现金。";
  const explanation = move === 0 ? "目标与原仓位相同。" : funding;
  const rows = [
    ["仓位", `${item.weightPercent}%`, `${targetPercent}%`],
    ["市值", item.marketValue, targetValue],
    [
      `前 ${Math.min(3, chart.count)} 项占比`,
      `${chart.topThreePercent}%`,
      `${topThreeAfter}%`,
    ],
  ] as const;
  return (
    <section
      aria-label={`H${item.rank} 调仓试算结果`}
      className="bg-success/5 mx-2 my-2 min-w-0 scroll-my-3 space-y-2 rounded-lg border p-3 text-[13px] leading-5 wrap-anywhere"
      data-allocation-scenario=""
    >
      <h4 className="flex flex-wrap justify-between gap-x-2 font-medium">
        <span>H{item.rank} 调仓试算</span>
        <span className="text-muted-foreground text-xs">
          金额 · {chart.currency}
        </span>
      </h4>
      <table className="w-full table-fixed text-right">
        <thead className="text-muted-foreground">
          <tr>
            <th className="w-[5rem] text-left font-normal" scope="col">
              项目
            </th>
            <th className="font-normal" scope="col">
              原分布
            </th>
            <th className="text-success font-medium" scope="col">
              假设调整后
            </th>
          </tr>
        </thead>
        <tbody className="divide-y border-y">
          {rows.map(([label, before, after]) => (
            <tr key={label}>
              <th className="py-1.5 text-left font-normal" scope="row">
                {label}
              </th>
              <td className="pl-1 font-mono">{before}</td>
              <td className="text-success pl-1 font-mono">{after}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="flex flex-wrap justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <dt className="text-muted-foreground text-xs">市值变化</dt>
          <dd className="font-mono">{change}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-muted-foreground text-xs">本次留存现金</dt>
          <dd className="font-mono">{cash}</dd>
        </div>
      </dl>
      <p className="text-muted-foreground text-xs leading-5">
        {explanation}
        按原总市值计算占比，持仓重新排名，现金不参与排名。仅供试算，不会下单或修改账本。
      </p>
    </section>
  );
}

function HoldingActions({
  chart,
  ask,
  rank,
}: {
  chart: AllocationChart;
  ask: Ask;
  rank: number;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const target = useRef<HTMLInputElement>(null);
  const limit = scenarioLimit(chart);
  const filings = holdingFilingQuestion(rank);
  const openFilings = useCallback(() => ask(filings), [ask, filings]);
  const expand = useCallback(() => {
    setOpen(!open);
    requestAnimationFrame(() => {
      const control = open ? toggle.current : target.current;
      control?.focus({ preventScroll: true });
      control
        ?.closest("[data-allocation-actions]")
        ?.scrollIntoView({ block: "nearest", behavior: "instant" });
    });
  }, [open]);
  const dismiss = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Escape" && !event.nativeEvent.isComposing) {
        event.preventDefault();
        expand();
      }
    },
    [expand]
  );
  const changed = useCallback(() => setInvalid(false), []);
  useEffect(() => {
    if (invalid) {
      target.current?.form?.scrollIntoView({
        block: "nearest",
        behavior: "instant",
      });
    }
  }, [invalid]);
  const submit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!(open && target.current)) {
        return;
      }
      const question = scenarioQuestion(chart, target.current.value);
      if (!question) {
        setInvalid(true);
        target.current.focus();
        return;
      }
      ask(question);
    },
    [ask, chart, open]
  );
  return (
    <div
      className="mx-2 mt-1 mb-3 min-w-0 scroll-my-3 space-y-2"
      data-allocation-actions=""
    >
      <div className="flex flex-wrap gap-2">
        {!limit && (
          <Button
            aria-controls={id}
            aria-expanded={open}
            className="h-11 flex-1 px-2"
            onClick={expand}
            ref={toggle}
            type="button"
            variant="secondary"
          >
            {open ? "收起试算" : "调仓试算"}
          </Button>
        )}
        <Button
          className="min-h-11 flex-1 px-2"
          onClick={openFilings}
          type="button"
          variant="secondary"
        >
          {filings}
        </Button>
      </div>
      {limit ? (
        <p className="text-muted-foreground text-[13px] leading-5">{limit}</p>
      ) : (
        <form
          className="min-w-0 space-y-2 pt-1"
          hidden={!open}
          id={id}
          noValidate
          onSubmit={submit}
        >
          <label
            className="block text-[13px] font-medium"
            htmlFor={`${id}-target`}
          >
            H{rank} 目标仓位（%）
          </label>
          <div className="flex min-w-0 items-center gap-2">
            <Input
              aria-describedby={`${id}-hint`}
              aria-invalid={invalid}
              autoComplete="off"
              className="bg-sheet h-11 min-w-0 flex-1 px-2 font-mono shadow-none"
              defaultValue={chart.scenario?.targetPercent}
              enterKeyHint="done"
              id={`${id}-target`}
              inputMode="decimal"
              onChange={changed}
              onKeyDown={dismiss}
              placeholder="例如 10"
              ref={target}
              required
              type="text"
            />
            <Button className="h-11 px-3" type="submit">
              开始试算
            </Button>
          </div>
          <p
            className="text-muted-foreground text-xs leading-5"
            id={`${id}-hint`}
          >
            以所选范围内的 {chart.currency}{" "}
            持仓总市值为基数。只做本机试算，不会下单。
          </p>
          {invalid === true && (
            <p className="text-destructive text-[13px] leading-5" role="alert">
              请输入 0 到 100 之间的数字，最多 4 位小数。不要在整数前补零或填写
              %。
            </p>
          )}
        </form>
      )}
    </div>
  );
}

export function AllocationScenario({
  chart,
  item,
  ask,
}: {
  chart: AllocationChart;
  item: Row;
  ask: Ask | undefined;
}) {
  return (
    <>
      {chart.scenario !== undefined && !scenarioLimit(chart) && (
        <ScenarioResult chart={chart} item={item} result={chart.scenario} />
      )}
      {ask !== undefined && (
        <HoldingActions ask={ask} chart={chart} rank={item.rank} />
      )}
    </>
  );
}
