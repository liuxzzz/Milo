"use client";

import { cn } from "cn";
import {
  ArrowRight,
  ArrowUpRight,
  ChartPie,
  FileChartColumn,
  NotebookPen,
} from "lucide-react";
import { Tabs } from "radix-ui";
import { type ChangeEvent, useCallback, useRef, useState } from "react";
import { links } from "./links";

const scenes = [
  {
    id: "memory",
    title: "个人记忆",
    Icon: NotebookPen,
    hint: "按你的投资原则核对持仓",
    question: ["我定的持仓上限，", "这次守住了吗？"],
    description:
      "把「单只持仓不超过 20%」存进个人记忆。下次复盘时，Milo 就能用同一条原则，按同币种的持仓总市值逐项核对。",
  },
  {
    id: "position",
    title: "持仓复盘",
    Icon: ChartPie,
    hint: "算清仓位变化的影响",
    question: ["中芯国际减仓后，", "能留出多少现金？"],
    description:
      "拖动滑块，比较不同目标仓位。每次试算都从同一份持仓出发，假设价格不变，忽略税费和交易限制，不会下单。",
  },
  {
    id: "filing",
    title: "财报跟踪",
    Icon: FileChartColumn,
    hint: "从财报原文核对持有理由",
    question: ["下次财报发布后，", "帮我看看毛利率。"],
    description:
      "如果你看重的是盈利能力，可以委托 Milo 每周检查中芯国际的公告。它会把毛利率变化和财报原文放在一起，供你对照当初的持有理由。",
  },
] as const;

const total = 100_000;
const initial = 32;
const limit = 20;
const money = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 });

function ComparisonBar({
  label,
  value,
  accent = false,
}: {
  label: string;
  value: number;
  accent?: boolean;
}) {
  return (
    <div className="grid grid-cols-[auto_1fr_auto] items-center gap-3 sm:gap-5">
      <span className="text-sm">{label}</span>
      <span aria-hidden className="bg-secondary h-2 overflow-hidden rounded-sm">
        <span
          className={cn(
            "bg-input block h-full rounded-sm",
            accent && "bg-success"
          )}
          style={{ width: `${value}%` }}
        />
      </span>
      <span className="font-mono text-sm">{value}%</span>
    </div>
  );
}

function Memory({ onCompare }: { onCompare: () => void }) {
  return (
    <>
      <p className="text-lg font-medium">
        中芯国际超出上限{" "}
        <strong className="text-success font-semibold">
          {initial - limit}
        </strong>{" "}
        个百分点
      </p>
      <div className="my-6 grid gap-4">
        <ComparisonBar accent label="当前占比" value={initial} />
        <ComparisonBar label="个人上限" value={limit} />
      </div>
      <button
        className="text-success inline-flex h-11 items-center gap-2 text-sm font-medium underline-offset-4 hover:underline"
        onClick={onCompare}
        type="button"
      >
        试算降到 {limit}% <ArrowRight aria-hidden size={16} />
      </button>
    </>
  );
}

function Position() {
  const [target, setTarget] = useState(limit);
  const value = (total * target) / 100;
  const cash = (total * initial) / 100 - value;

  const changeTarget = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    setTarget(event.currentTarget.valueAsNumber);
  }, []);

  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <label className="font-medium" htmlFor="site-target">
          目标仓位{" "}
          <strong className="text-success font-mono text-lg">{target}%</strong>
        </label>
        <span className="text-muted-foreground text-sm">
          原组合市值 ¥{money.format(total)}
        </span>
      </div>
      <input
        aria-valuetext={`原组合市值的 ${target}%`}
        className="accent-success mt-2 h-11 w-full cursor-pointer focus-visible:outline-2"
        id="site-target"
        max={initial}
        min={0}
        onChange={changeTarget}
        step={1}
        type="range"
        value={target}
      />
      <div
        aria-hidden
        className="text-muted-foreground -mt-2 flex justify-between text-xs"
      >
        <span>0%</span>
        <span>当前 {initial}%</span>
      </div>
      <output
        className="text-muted-foreground mt-5 grid grid-cols-2 gap-2 border-t pt-4 text-sm"
        htmlFor="site-target"
      >
        <span>
          目标市值{" "}
          <span className="text-foreground mt-1 block text-lg tabular-nums sm:text-2xl">
            ¥{money.format(value)}
          </span>
        </span>
        <span>
          留存现金{" "}
          <span className="text-success mt-1 block text-lg tabular-nums sm:text-2xl">
            ¥{money.format(cash)}
          </span>
        </span>
      </output>
    </>
  );
}

function Filing() {
  return (
    <>
      <p className="text-lg font-medium">
        中芯国际毛利率环比上升{" "}
        <strong className="text-success font-semibold">4.6</strong> 个百分点
      </p>
      <div className="my-6 grid gap-4">
        <ComparisonBar accent label="2026 Q3" value={29.9} />
        <ComparisonBar label="2026 Q2" value={25.3} />
      </div>
      <a
        className="site-link text-success"
        href={links.marginReport}
        rel="noreferrer"
        target="_blank"
      >
        中芯国际三季度业绩公告 · 第 1 页 <ArrowUpRight aria-hidden size={16} />
      </a>
    </>
  );
}

export function Examples() {
  const [active, setActive] = useState("memory");
  const positionTab = useRef<HTMLButtonElement>(null);

  const comparePosition = useCallback(() => {
    setActive("position");
    positionTab.current?.focus({ preventScroll: true });
  }, []);

  return (
    <section
      aria-label="使用场景"
      className="site-wrap scroll-mt-4 border-t"
      id="examples"
    >
      <Tabs.Root onValueChange={setActive} value={active}>
        <Tabs.List aria-label="选择使用场景" className="grid grid-cols-3">
          {scenes.map(({ id, title, hint, Icon }) => (
            <Tabs.Trigger
              className="site-tab flex flex-col items-center justify-center gap-x-4 gap-y-2 px-1 py-5 md:flex-row md:justify-start md:py-8 lg:py-10"
              key={id}
              ref={id === "position" ? positionTab : undefined}
              value={id}
            >
              <Icon
                aria-hidden
                className="text-success size-6 shrink-0 md:size-7"
                strokeWidth={1.55}
              />
              <span className="grid gap-1 text-left">
                <span className="text-[15px] font-medium md:text-lg">
                  {title}
                </span>
                <span className="text-muted-foreground hidden text-sm md:block">
                  {hint}
                </span>
              </span>
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        {scenes.map(({ id, title, question, description }) => (
          <Tabs.Content
            className="grid items-center gap-8 border-t py-12 md:grid-cols-[0.86fr_1.14fr] md:gap-14 md:py-16 lg:gap-24 lg:py-20"
            key={id}
            value={id}
          >
            <div>
              <h2 className="text-2xl leading-snug font-medium tracking-tight md:text-[clamp(1.6rem,2.4vw,2.15rem)]">
                “{question[0]}
                <br />
                {question[1]}”
              </h2>
              <p className="text-muted-foreground mt-4 max-w-prose text-base leading-7 text-pretty">
                {description}
              </p>
            </div>
            <div className="bg-sheet rounded-2xl border px-5 pt-5 pb-4 sm:px-8 sm:pt-7 sm:pb-6">
              <div className="mb-6 flex items-center justify-between gap-4 border-b pb-5">
                <span className="milo-signature">Milo</span>
                <span className="text-muted-foreground text-xs">
                  {title} · {id === "filing" ? "公开财报" : "模拟持仓"}
                </span>
              </div>
              {id === "memory" && <Memory onCompare={comparePosition} />}
              {id === "position" && <Position />}
              {id === "filing" && <Filing />}
            </div>
          </Tabs.Content>
        ))}
      </Tabs.Root>
    </section>
  );
}
