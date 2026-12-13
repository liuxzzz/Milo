"use client";

import {
  type ConversationDirectory,
  type ConversationSummary,
  chatRequestIdSchema,
  conversationDirectorySchema,
} from "@milo/contracts";
import {
  Activity,
  BookOpen,
  ChevronRight,
  LockKeyhole,
  Menu,
  MessageSquare,
  PanelLeftClose,
  Plus,
  SquarePen,
} from "lucide-react";
import Link from "next/link";
import {
  type MouseEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { HoldingsSnapshotEntry } from "@/components/holdings-snapshot-entry";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { AssistantWorkspace } from "./assistant-workspace";
import {
  chatTurnKey,
  readChatSession,
  readDraft,
  writeDraft,
} from "./chat-session";
import {
  addConversation,
  conversationApi,
  errorText,
} from "./conversation-api";

// Simultaneous first visits resolve to one empty conversation for the local owner.
const firstId = "136ec381-f8e2-40fb-adce-07a5b01023ae";

const selectedKey = "milo.selected-conversation";
function lastSelected() {
  try {
    return sessionStorage.getItem(selectedKey);
  } catch {
    return null;
  }
}
function selectedFromUrl() {
  return chatRequestIdSchema.safeParse(
    new URL(location.href).searchParams.get("chat")
  ).data;
}
function navigate(id: string, replace = false) {
  const url = new URL(location.href);
  url.searchParams.set("chat", id);
  if (replace) {
    history.replaceState(null, "", url);
  } else {
    history.pushState(null, "", url);
  }
}

function Navigation({
  rows,
  selected,
  onSelect,
  onCreate,
  creating,
  close,
}: {
  rows: ConversationSummary[];
  selected: string | null;
  onSelect: (id: string) => void;
  onCreate: () => void;
  creating: boolean;
  close?: () => void;
}) {
  const choose = useCallback(
    (event: MouseEvent<HTMLButtonElement>) =>
      onSelect(event.currentTarget.value),
    [onSelect]
  );
  return (
    <div className="nav-inner">
      <div className="brand-row">
        <span aria-hidden="true" className="milo-monogram">
          m.
        </span>
        <div>
          <div className="brand-name">Milo</div>
          <div className="brand-caption">个人投资 Agent</div>
        </div>
        {close ? (
          <Button
            aria-label="关闭导航"
            className="ml-auto size-11"
            onClick={close}
            size="icon"
            variant="ghost"
          >
            <PanelLeftClose />
          </Button>
        ) : null}
      </div>
      <Button className="new-chat" disabled={creating} onClick={onCreate}>
        <SquarePen size={17} />
        新对话
      </Button>
      <Link className="history-item" href="/app" prefetch={false}>
        <Activity size={15} />
        今日投研
      </Link>
      <nav aria-label="历史对话" className="history-nav">
        <h2>研究对话</h2>
        {rows.map((row) => (
          <button
            aria-current={row.id === selected ? "page" : undefined}
            className={cn("history-item", row.id === selected && "selected")}
            key={row.id}
            onClick={choose}
            type="button"
            value={row.id}
          >
            <MessageSquare size={15} />
            <span>{row.title}</span>
          </button>
        ))}
      </nav>
      <div className="local-note">
        <LockKeyhole size={15} />
        对话保存在本机
      </div>
    </div>
  );
}

async function initialConversation(
  refresh: () => Promise<ConversationDirectory>
) {
  const legacy = readChatSession();
  const migrated = legacy[0]
    ? (await addConversation(legacy[0].id, legacy)).id
    : undefined;
  const { conversations } = await refresh();
  const link = selectedFromUrl() ?? lastSelected();
  const existing =
    conversations.find((row) => row.id === link)?.id ??
    migrated ??
    conversations[0]?.id;
  return {
    id: existing ?? (await addConversation(firstId)).id,
    created: !existing,
    migrated,
  };
}
function finishMigration(migrated: string | undefined, id: string) {
  const draft = readDraft();
  if (draft) {
    writeDraft(draft, migrated ?? id);
    writeDraft("");
  }
  if (migrated) {
    try {
      sessionStorage.removeItem(chatTurnKey);
    } catch {
      /* Storage can be disabled. */
    }
  }
}
function reloadPage() {
  location.reload();
}

export function WorkspaceShell() {
  const [directory, setDirectory] = useState<ConversationDirectory>({
    conversations: [],
    tracking: [],
  });
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const changing = useRef<boolean>(false);
  const directoryRequest = useRef(0);
  const refresh = useCallback(async () => {
    directoryRequest.current += 1;
    const version = directoryRequest.current;
    const snapshot = conversationDirectorySchema.parse(
      await conversationApi("")
    );
    if (version === directoryRequest.current) {
      setDirectory(snapshot);
    }
    return snapshot;
  }, []);
  const select = useCallback((id: string, replace = false) => {
    setSelected(id);
    try {
      sessionStorage.setItem(selectedKey, id);
    } catch {
      /* The URL still identifies the conversation. */
    }
    if (selectedFromUrl() !== id) {
      navigate(id, replace);
    }
    dialog.current?.close();
  }, []);
  useEffect(() => {
    let alive = true;
    async function initialize() {
      try {
        const { id, migrated, created } = await initialConversation(refresh);
        if (!alive) {
          return;
        }
        finishMigration(migrated, id);
        select(id, true);
        if (created) {
          await refresh();
        }
      } catch (cause) {
        if (alive) {
          setError(errorText(cause));
        }
      } finally {
        if (alive) {
          setBusy(false);
        }
      }
    }
    void initialize();
    const pop = () => {
      const id = selectedFromUrl();
      if (id) {
        select(id, true);
      }
    };
    const focus = () => {
      void refresh().catch(() => undefined);
    };
    window.addEventListener("popstate", pop);
    window.addEventListener("focus", focus);
    return () => {
      alive = false;
      window.removeEventListener("popstate", pop);
      window.removeEventListener("focus", focus);
    };
  }, [refresh, select]);
  const create = useCallback(async () => {
    if (changing.current || busy) {
      return;
    }
    changing.current = true;
    setBusy(true);
    setError("");
    try {
      const row = await addConversation(crypto.randomUUID());
      setDirectory((value) => ({
        ...value,
        conversations: [
          row,
          ...value.conversations.filter((r) => r.id !== row.id),
        ],
      }));
      select(row.id);
      void refresh().catch(() => undefined);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      changing.current = false;
      setBusy(false);
    }
  }, [busy, refresh, select]);
  const close = useCallback(() => dialog.current?.close(), []);
  const open = useCallback(() => dialog.current?.showModal(), []);
  const saved = useCallback(() => {
    void refresh().catch(() => undefined);
  }, [refresh]);
  const nav = {
    rows: directory.conversations,
    selected,
    onSelect: select,
    onCreate: create,
    creating: busy,
  };
  const title =
    directory.conversations.find((c) => c.id === selected)?.title ?? "新对话";
  return (
    <div className="workspace-layout">
      <aside className="desktop-nav">
        <Navigation {...nav} />
      </aside>
      <dialog aria-label="研究空间导航" className="mobile-nav" ref={dialog}>
        <Navigation {...nav} close={close} />
      </dialog>
      <section aria-label="投资研究空间" className="workspace-main">
        <header className="workspace-bar">
          <Button
            aria-label="打开研究对话"
            className="nav-trigger size-11"
            onClick={open}
            size="icon"
            variant="ghost"
          >
            <Menu />
          </Button>
          <BookOpen className="bar-book" size={16} />
          <span className="bar-label">研究空间</span>
          <ChevronRight size={13} />
          <span className="current-title">{title}</span>
          <HoldingsSnapshotEntry />
          <Button
            aria-label="新对话"
            className="mobile-new size-11"
            disabled={busy}
            onClick={create}
            size="icon"
            variant="ghost"
          >
            <Plus />
          </Button>
        </header>
        {error.length > 0 && (
          <div className="workspace-alert" role="alert">
            {error}{" "}
            <button onClick={reloadPage} type="button">
              重新加载
            </button>
          </div>
        )}
        {selected ? (
          <AssistantWorkspace
            id={selected}
            key={selected}
            onSaved={saved}
            tracking={directory.tracking}
          />
        ) : (
          <div className="workspace-loading">
            <Activity size={20} />
            {busy ? "正在打开研究空间…" : "暂时无法打开研究空间"}
          </div>
        )}
      </section>
    </div>
  );
}
