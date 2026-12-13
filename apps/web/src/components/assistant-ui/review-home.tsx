"use client";
import { useAui } from "@assistant-ui/react";
import { type Mandate, watchLabels } from "@milo/contracts";
import { issuerName, pendingReviews } from "@milo/domain";
import { ArrowRight, ArrowUpRight, BookOpen, Plus } from "lucide-react";
import { type MouseEventHandler, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { maxQuestionLength, writeDraft } from "./chat-session";

type Click = MouseEventHandler<HTMLButtonElement>;
interface Props {
  compact: boolean;
  failed: boolean;
  id: string;
  mandates: Mandate[] | null;
  onNew: Click;
  onOpen: Click;
  secConfigured: boolean | null;
}

function ResearchPrint() {
  return (
    <svg
      aria-hidden="true"
      className="w-32 shrink-0 max-sm:hidden lg:w-48"
      viewBox="0 0 220 166"
    >
      <defs>
        <pattern
          height="12"
          id="points"
          patternUnits="userSpaceOnUse"
          width="12"
        >
          <circle cx="6" cy="6" fill="#c6c1b7" r="0.9" />
        </pattern>
        <g id="folio" stroke="#47453f" strokeLinejoin="round" strokeWidth="1.3">
          <path d="M35 80 101 118 188 68V74L101 124 35 86Z" fill="#d4d1c9" />
          <path d="M35 80 101 118 188 68 122 30Z" fill="#faf9f5" />
          <path d="M101 118v6" />
        </g>
      </defs>
      <path d="M0 0H220V166H0Z" fill="url(#points)" />
      <ellipse cx="110" cy="124" fill="#191615" opacity=".06" rx="85" ry="20" />
      <use href="#folio" y="22" />
      <use href="#folio" y="11" />
      <use href="#folio" />
      <g fill="none" stroke="#68665c" strokeWidth="1.2">
        <path d="m58 80 20 11m-15-14 32 18M83 66l35 20m-30-23 35 20m-30-23 35 20" />
        <path d="m36 68 0-15 86-49 66 38v14" strokeDasharray="4 4" />
      </g>
      <path
        d="m109 52 8-5 15 9-8 5zm13-7 8-5 27 16-8 5z"
        fill="#718675"
        stroke="#364636"
      />
    </svg>
  );
}

const prompts = [
  ["看持仓分布", "我最大的三项持仓是什么？按币种分别计算集中度。"],
  [
    "读一份财报",
    "中芯国际最近一期财报里，营收和经营现金流同比变化一致吗？请给出原文。",
  ],
  [
    "复查我的判断",
    "我有哪些长期持有理由值得复查？请对照当时的理由和最新证据，说明还缺什么。",
  ],
] as const;

function Suggestions({ id }: { id: string }) {
  const aui = useAui();
  const suggest = useCallback<Click>(
    (e) => {
      const existing = aui.composer.getState().text;
      const text = existing
        ? `${existing}\n${e.currentTarget.value}`
        : e.currentTarget.value;
      if (text.length <= maxQuestionLength) {
        aui.composer.setText(text);
        writeDraft(text, id);
      }
      document
        .querySelector<HTMLTextAreaElement>('textarea[aria-label="投资问题"]')
        ?.focus();
    },
    [aui, id]
  );
  return (
    <div className="mt-6 flex flex-wrap gap-x-5">
      {prompts.map(([label, question]) => (
        <button
          className="text-muted-foreground hover:text-foreground flex min-h-11 items-center gap-1 text-sm"
          key={label}
          onClick={suggest}
          type="button"
          value={question}
        >
          {label}
          <ArrowUpRight size={14} />
        </button>
      ))}
    </div>
  );
}

function statusOf(row: Mandate, sec: boolean | null) {
  if (row.source === "sec" && sec === false) {
    return "待配置 SEC";
  }
  if (row.lastCheckFailed) {
    return "检查失败";
  }
  if (!row.checkedAt) {
    return "待首次检查";
  }
  return row.cadence === "weekly" ? "每周检查" : "每天检查";
}

export function ReviewHome({
  id,
  compact,
  mandates,
  failed,
  onNew,
  onOpen,
  secConfigured,
}: Props) {
  const active = mandates?.filter((row) => row.status === "active") ?? [];
  const queue = pendingReviews(active);
  const [first] = queue;
  const heading = active.length ? "你的长期跟踪" : "为什么愿意长期持有？";
  const count = queue.length;
  const watch = first?.filing.watch;
  const subtitle = count
    ? `近期 ${count} 份披露待判断`
    : `${active.length} 项跟踪中`;
  const caption = mandates ? subtitle : "正在读取…";
  const countText = failed ? "读取失败" : caption;
  const title = first ? "回看当初的持有理由" : heading;
  if (compact) {
    return (
      <div className="border-border flex items-center justify-between gap-2 border-b px-4 text-sm sm:px-8">
        <Button className="min-h-11 px-1" onClick={onOpen} variant="ghost">
          <BookOpen />
          长期跟踪
          <span className="text-muted-foreground text-xs">{countText}</span>
        </Button>
        <Button className="min-h-11 px-1" onClick={onNew} variant="ghost">
          <Plus />
          新建委托
        </Button>
      </div>
    );
  }
  return (
    <div className="start-scroll">
      <div className="research-start">
        <header className="start-heading">
          <div className="min-w-0">
            <p className="font-mono text-xs tracking-widest">
              MILO　/　长期投资
            </p>
            <h1>{title}</h1>
            <p>
              {first
                ? "看看新披露改变了什么，再决定是否调整判断。"
                : "写下看好一家公司的理由。财报发布后，我会核对你关心的变化，附上原文供你判断。"}
            </p>
          </div>
          <ResearchPrint />
        </header>
        <div className="mt-6 flex flex-wrap items-center gap-2">
          {first !== undefined && (
            <Button
              className="min-h-11"
              onClick={onOpen}
              value={first.mandate.id}
            >
              查看待判断的披露 <ArrowRight />
            </Button>
          )}
          <Button
            className="min-h-11"
            onClick={onNew}
            variant={first ? "outline" : "default"}
          >
            <Plus />
            新建委托
          </Button>
          <Button className="min-h-11" onClick={onOpen} variant="ghost">
            长期跟踪与投资原则 <ArrowRight />
          </Button>
        </div>
        {failed === true && (
          <p className="text-destructive mt-4 text-sm" role="alert">
            未能更新委托。打开长期跟踪后可重试。
          </p>
        )}
        {!(mandates || failed) && (
          <p className="text-muted-foreground mt-4 text-sm" role="status">
            {caption}
          </p>
        )}
        {first !== undefined && (
          <button
            className="border-border hover:bg-secondary mt-6 grid w-full gap-1.5 rounded-lg border p-4 text-left"
            onClick={onOpen}
            type="button"
            value={first.mandate.id}
          >
            <span className="text-muted-foreground text-xs">
              {subtitle}　/　{first.filing.filedOn}
            </span>
            <strong className="text-base font-medium">
              {issuerName(first.mandate)}　
              {watch !== undefined &&
                {
                  triggered: `${watchLabels[watch.metric]}同比下降`,
                  unknown: `${watchLabels[watch.metric]}缺少可比数据`,
                  clear: `${watchLabels[watch.metric]}同比未下降`,
                }[watch.outcome]}
            </strong>
            {watch?.evidence ? (
              <span className="line-clamp-2 text-sm leading-6 wrap-anywhere">
                {watch.evidence.split("\n")[0]}
              </span>
            ) : null}
            <span className="text-muted-foreground line-clamp-2 text-sm wrap-anywhere">
              {first.filing.thesisAtReview ? "当时的理由　" : "跟踪事项　"}
              {first.filing.thesisAtReview?.rationale ??
                first.filing.questionAtReview ??
                first.filing.title}
            </span>
          </button>
        )}
        {active.length > 0 && (
          <section aria-label="我的委托" className="mt-6">
            <div className="text-muted-foreground mb-2 text-xs">
              跟踪中 · {active.length}
            </div>
            {active.slice(0, 3).map((row) => (
              <button
                className="border-border hover:bg-secondary grid min-h-14 w-full grid-cols-[1fr_auto] items-center gap-x-2 border-t py-3 text-left text-sm"
                key={row.id}
                onClick={onOpen}
                type="button"
                value={row.id}
              >
                <span className="font-medium">{issuerName(row)}</span>
                <span className="text-muted-foreground text-xs">
                  {statusOf(row, secConfigured)}
                </span>
                <span className="text-muted-foreground col-span-2 truncate">
                  {row.question}
                </span>
              </button>
            ))}
          </section>
        )}
        <Suggestions id={id} />
      </div>
    </div>
  );
}
