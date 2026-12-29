"use client";
import { type TradePriceBook, tradePriceCsv } from "@milo/contracts";
import {
  type ChangeEvent,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  previewPrices,
  priceMessage,
  priceRange,
  readPrices,
  replacePrices,
  templateFor,
} from "./trade-price-api";

type Preview = { csv: string; rows: TradePriceBook["rows"] } | { csv: null };
function download(csv: string, label: string) {
  const url = URL.createObjectURL(
    new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" })
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `milo-${label}.csv`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function blank() {
  download(tradePriceCsv([]), "prices-blank");
}
function usePrices(month: string) {
  const [data, setData] = useState<TradePriceBook>();
  const [pending, setPending] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const current = useRef<AbortController | null>(null);
  const run = useCallback(
    async (fn: (signal: AbortSignal) => Promise<void>, reload = false) => {
      current.current?.abort();
      const controller = new AbortController();
      current.current = controller;
      setBusy(true);
      setError("");
      setNotice("");
      setPending(null);
      try {
        await fn(controller.signal);
      } catch (issue) {
        if (!controller.signal.aborted) {
          setError(priceMessage(issue));
          if (reload) {
            setData(undefined);
          }
        }
      } finally {
        if (!controller.signal.aborted) {
          setBusy(false);
        }
      }
    },
    []
  );
  const load = useCallback(
    () =>
      run(async (signal) => {
        const book = await readPrices(signal);
        signal.throwIfAborted();
        setData(book);
      }, true),
    [run]
  );
  useEffect(() => {
    load().catch(() => undefined);
    return () => current.current?.abort();
  }, [load]);
  const template = () =>
    run(async (signal) => {
      const { keys, skipped } = await templateFor(month, signal);
      signal.throwIfAborted();
      if (keys.length) {
        download(tradePriceCsv(keys), `prices-${month}`);
      }
      const result = keys.length
        ? `已生成 ${keys.length} 行，跨账户相同记录已合并。`
        : "该月暂无可预填的单向交易。";
      setNotice(
        skipped ? `${result}已跳过 ${skipped} 组双向或标识不明的交易。` : result
      );
    });
  const choose = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) {
      return run(async (signal) => {
        const preview = await previewPrices(file);
        signal.throwIfAborted();
        setPending(preview);
      });
    }
  };
  const confirm = () =>
    run(async (signal) => {
      if (!(data && pending)) {
        return;
      }
      const next = await replacePrices(data, pending.csv, signal);
      signal.throwIfAborted();
      setData(next);
      setNotice(
        next.rows.length
          ? "行情已保存。在本机提问「追涨杀跌」查看结果。"
          : "已清空行情。原月报与历史对话保持不变。"
      );
    }, true);
  return {
    data,
    pending,
    cancel: () => setPending(null),
    clear: () => {
      setNotice("");
      setError("");
      setPending({ csv: null });
    },
    save: () => {
      if (data) {
        download(tradePriceCsv(data.rows), "prices");
      }
    },
    busy,
    error,
    notice,
    load,
    template,
    choose,
    confirm,
  };
}

type Controls = ReturnType<typeof usePrices>;
function Confirm({
  pending,
  controls,
}: {
  pending: Preview;
  controls: Controls;
}) {
  const clear = pending.csv === null;
  const rows = clear ? [] : pending.rows;
  const [first] = rows;
  return (
    <div className="bg-sheet space-y-2 rounded-lg border p-3">
      {clear ? (
        <p>清空所有月份的补充行情？月报及已生成的对话仍会保留。</p>
      ) : (
        <>
          <p className="font-medium">
            将替换全部月份的行情 · {priceRange(rows)}
          </p>
          {first !== undefined && (
            <p className="text-muted-foreground">
              首行　{first.date} · {first.market} {first.symbol} ·{" "}
              {first.currency}
              <br />
              {first.baseDate} 收盘 {first.baseClose} → {first.priorDate} 收盘{" "}
              {first.priorClose}
              <br />
              {first.adjustment} · {first.source}
            </p>
          )}
          <p>
            确认前请核实入账日即成交日、此前两个交易日相邻且收盘价口径一致。Milo
            无法验证外部来源、休市或停牌。
          </p>
        </>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          className="min-h-11"
          onClick={controls.confirm}
          type="button"
          variant={clear ? "destructive" : "default"}
        >
          {clear ? "确认清空行情" : "已核对，替换全部"}
        </Button>
        <Button
          className="min-h-11"
          onClick={controls.cancel}
          type="button"
          variant="ghost"
        >
          取消
        </Button>
      </div>
    </div>
  );
}
function PriceEditor({ month }: { month: string }) {
  const controls = usePrices(month);
  const { data, pending, error, busy, notice } = controls;
  const status = busy ? "正在处理行情…" : notice;
  return (
    <div className="space-y-3 pb-2 text-[13px] leading-5 wrap-anywhere">
      <p className="text-muted-foreground">
        用成交前两日的收盘价核对追涨杀跌。只保存在本机，独立于同花顺月报。每次导入会替换全部行情，请先导出并合并要保留的记录。
      </p>
      {data !== undefined && (
        <p className="font-medium">全部月份 · {priceRange(data.rows)}</p>
      )}
      <p aria-live="polite" className="empty:hidden">
        {status}
      </p>
      {error !== "" && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
      {!(busy || data) && (
        <Button
          className="min-h-11"
          onClick={controls.load}
          type="button"
          variant="outline"
        >
          重新载入行情
        </Button>
      )}
      {!busy && data !== undefined && pending === null && (
        <>
          <div className="flex flex-wrap gap-2">
            <Button
              className="min-h-11"
              onClick={controls.template}
              type="button"
              variant="outline"
            >
              下载 {month} 模板
            </Button>
            <Button
              className="min-h-11"
              onClick={blank}
              type="button"
              variant="ghost"
            >
              空表
            </Button>
            {data.rows.length > 0 && (
              <Button
                className="min-h-11"
                onClick={controls.save}
                type="button"
                variant="outline"
              >
                导出全部行情
              </Button>
            )}
          </div>
          <p className="text-muted-foreground">
            模板含交易日期、原市场和代码，请按文本打开以保留前导零。币种填
            CNY、HKD 或
            USD，口径填前复权、后复权或无除权除息，来源填简短名称。日期格式
            YYYY-MM-DD。
          </p>
          <label className="grid min-w-0 gap-1">
            预览 UTF-8 CSV · 最多 2,000 行、512 KiB
            <Input
              accept=".csv,text/csv"
              className="h-11 py-2"
              onChange={controls.choose}
              type="file"
            />
          </label>
          {data.rows.length > 0 && (
            <Button
              className="text-destructive min-h-11"
              onClick={controls.clear}
              type="button"
              variant="ghost"
            >
              清空全部行情
            </Button>
          )}
        </>
      )}
      {pending !== null && !busy && (
        <Confirm controls={controls} pending={pending} />
      )}
    </div>
  );
}
export function TradePrices({ month }: { month: string }) {
  const [open, setOpen] = useState(false);
  const toggle = useCallback(
    (event: SyntheticEvent<HTMLDetailsElement>) =>
      setOpen(event.currentTarget.open),
    []
  );
  return (
    <details className="min-w-0 border-t" onToggle={toggle}>
      <summary className="focus-visible:outline-ring min-h-11 cursor-pointer rounded-sm py-3 text-sm font-medium focus-visible:outline-2">
        补充交易前行情
      </summary>
      {open === true && <PriceEditor month={month} />}
    </details>
  );
}
