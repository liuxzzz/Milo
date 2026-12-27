"use client";

import {
  type ModelSettings,
  modelErrorMessage,
  modelListSchema,
  modelSettingsSchema,
  verifyModelSchema,
} from "@milo/contracts";
import {
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  Eye,
  EyeOff,
  LockKeyhole,
} from "lucide-react";
import {
  type ChangeEvent,
  type FormEvent,
  useCallback,
  useEffect,
  useId,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export async function requestModel(
  method: "GET" | "POST" | "PUT",
  body?: object,
  signal?: AbortSignal
) {
  const response = await fetch("/api/model", {
    method,
    cache: "no-store",
    signal: signal ?? null,
    ...(body && {
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    }),
  });
  if (!response.ok) {
    throw new Error(modelErrorMessage(response.status));
  }
  const data: unknown = await response.json();
  return data;
}

interface ModelProps {
  onSave: (value: ModelSettings) => void;
  settings: ModelSettings;
}

function KeyField({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (key: string) => void;
  disabled: boolean;
}) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const toggle = useCallback(() => setVisible((v) => !v), []);
  const edit = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value),
    [onChange]
  );
  return (
    <>
      <div className="flex items-center justify-between">
        <label className="text-sm font-medium" htmlFor={id}>
          DeepSeek API Key
        </label>
        <a
          className="text-muted-foreground hover:text-foreground inline-flex min-h-11 items-center gap-1 text-[13px]"
          href="https://platform.deepseek.com/api_keys"
          rel="noopener noreferrer"
          target="_blank"
        >
          获取密钥 <ArrowUpRight aria-hidden className="size-3.5" />
        </a>
      </div>
      <div className="relative">
        <Input
          autoCapitalize="none"
          autoComplete="off"
          autoCorrect="off"
          className="border-border bg-sheet focus-visible:ring-ring/10 h-13 rounded-xl pr-13 pl-4 font-mono text-base shadow-xs"
          disabled={disabled}
          id={id}
          maxLength={1024}
          onChange={edit}
          placeholder="sk-…"
          required
          spellCheck={false}
          type={visible ? "text" : "password"}
          value={value}
        />
        <Button
          aria-label={visible ? "隐藏密钥" : "显示密钥"}
          className="text-muted-foreground absolute top-1 right-1 size-11 rounded-lg"
          onClick={toggle}
          size="icon"
          type="button"
          variant="ghost"
        >
          {visible ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
        </Button>
      </div>
    </>
  );
}

export function ModelForm({
  settings,
  onSave,
  inDialog = false,
}: ModelProps & { inDialog?: boolean }) {
  const [key, setKey] = useState("");
  const [models, setModels] = useState(settings.models);
  const [selected, setSelected] = useState(settings.model ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const id = useId();
  const choose = models.length > 0;
  const existing = settings.configured && !key && choose;
  useEffect(() => {
    if (!existing) {
      return;
    }
    const controller = new AbortController();
    requestModel("POST", {}, controller.signal)
      .then((data) => {
        const list = modelListSchema.parse(data);
        if (!controller.signal.aborted) {
          setModels(list.models);
          setSelected((value) => (list.models.includes(value) ? value : ""));
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setError("未能更新模型列表，暂时显示上次结果。");
        }
      });
    return () => controller.abort();
  }, [existing]);

  const submit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      event.stopPropagation();
      if (busy) {
        return;
      }
      const credentials = verifyModelSchema.safeParse(
        existing ? {} : { apiKey: key }
      );
      if (!credentials.success) {
        setError("请检查 API Key 是否完整，且不含空格。");
        return;
      }
      setBusy(true);
      setError("");
      try {
        if (choose) {
          const saved = modelSettingsSchema.parse(
            await requestModel("PUT", { ...credentials.data, model: selected })
          );
          setKey("");
          onSave(saved);
        } else {
          const data = modelListSchema.parse(
            await requestModel("POST", credentials.data)
          );
          setModels(data.models);
          setSelected(data.models.length === 1 ? (data.models[0] ?? "") : "");
        }
      } catch (cause) {
        setError(
          cause instanceof Error && cause.name === "Error"
            ? cause.message
            : "未能连接本机服务，请重试。"
        );
      } finally {
        setBusy(false);
      }
    },
    [busy, choose, existing, key, onSave, selected]
  );
  const changeKey = useCallback(() => {
    setModels([]);
    setKey("");
    setError("");
  }, []);
  const saveLabel = settings.configured || inDialog ? "保存" : "开始对话";
  const action = choose ? saveLabel : "继续";
  const working = choose ? "正在保存…" : "正在验证…";
  const label = busy ? working : action;
  return (
    <form autoComplete="off" onSubmit={submit}>
      {choose ? (
        <>
          <div className="flex items-center justify-between">
            <label className="text-sm font-medium" htmlFor={id}>
              选择模型
            </label>
            <Button
              className="text-muted-foreground h-11 px-0 text-[13px]"
              disabled={busy}
              onClick={changeKey}
              type="button"
              variant="link"
            >
              更换密钥
            </Button>
          </div>
          <Select disabled={busy} onValueChange={setSelected} value={selected}>
            <SelectTrigger
              className="bg-sheet border-border w-full rounded-xl px-4 text-[15px] data-[size=default]:h-13 *:data-[slot=select-value]:truncate"
              id={id}
            >
              <SelectValue placeholder="选择 DeepSeek 模型" />
            </SelectTrigger>
            <SelectContent
              className="bg-sheet max-w-(--radix-select-trigger-width) rounded-xl p-0.5"
              position="popper"
            >
              {models.map((model) => (
                <SelectItem
                  className="min-h-11 rounded-lg break-all"
                  key={model}
                  value={model}
                >
                  {model}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </>
      ) : (
        <KeyField disabled={busy} onChange={setKey} value={key} />
      )}
      {error.length > 0 && (
        <p className="text-destructive mt-3 text-sm" role="alert">
          {error}
        </p>
      )}
      <Button
        className="mt-4 h-12 w-full rounded-xl text-[15px]"
        disabled={busy || (choose && !selected)}
        type="submit"
      >
        {label}
        {!busy && <ArrowRight aria-hidden />}
      </Button>
      <p className="text-muted-foreground mt-5 flex items-center justify-center gap-1.5 text-[13px]">
        <LockKeyhole aria-hidden className="size-3.5 shrink-0" />
        密钥保存在本机，仅用于请求 DeepSeek
      </p>
    </form>
  );
}

export function ModelControl({
  settings,
  onSave,
  local,
}: ModelProps & { local: boolean }) {
  const [open, setOpen] = useState(false);
  const save = useCallback(
    (value: ModelSettings) => {
      onSave(value);
      setOpen(false);
    },
    [onSave]
  );
  const name = (
    <span className="truncate">{settings.model ?? "设置 DeepSeek"}</span>
  );
  if (!local) {
    return (
      <span className="text-muted-foreground flex min-w-0 px-2 text-sm">
        {settings.configured ? name : "请在主机上设置 DeepSeek"}
      </span>
    );
  }
  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger asChild>
        <Button
          aria-label={
            settings.model
              ? `更换模型或密钥，当前 ${settings.model}`
              : "设置 DeepSeek"
          }
          className="text-muted-foreground h-11 min-w-0 shrink gap-1 rounded-full text-[13px] font-normal has-[>svg]:px-2"
          type="button"
          variant="ghost"
        >
          {name}
          <ChevronDown aria-hidden className="size-3.5" />
        </Button>
      </DialogTrigger>
      <DialogContent className="rounded-2xl sm:max-w-md sm:p-8">
        <DialogTitle>模型设置</DialogTitle>
        <DialogDescription
          className={settings.configured ? "sr-only" : "text-sm"}
        >
          {settings.configured
            ? "选择 DeepSeek 模型或更换 API Key。"
            : "填写密钥后会向 DeepSeek 验证可用模型。保存设置后，复盘问题仍留在本机。"}
        </DialogDescription>
        <ModelForm inDialog onSave={save} settings={settings} />
      </DialogContent>
    </Dialog>
  );
}
