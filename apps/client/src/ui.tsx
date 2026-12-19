import type { FilingSource } from "@milo/contracts";
import { Button, Text, View } from "@tarojs/components";
import type { ReactNode } from "react";

export function issuerName(source: FilingSource, issuerId: string) {
  return source === "smic" ? "中芯国际 · 688981" : `SEC · ${issuerId}`;
}

export function timestamp(value: string) {
  return new Date(value).toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

interface ControlProps {
  children: ReactNode;
  disabled?: boolean;
  onClick: () => void;
  pressed?: boolean;
}

export function ClientButton({
  children,
  className,
  current = false,
  pressed,
  disabled = false,
  onClick,
}: ControlProps & { className: string; current?: boolean }) {
  if (process.env.TARO_ENV === "h5") {
    return (
      <button
        aria-current={current ? "page" : undefined}
        aria-pressed={pressed}
        className={className}
        disabled={disabled}
        onClick={onClick}
        type="button"
      >
        {children}
      </button>
    );
  }

  return (
    <Button
      ariaSelected={pressed ?? current}
      className={className}
      disabled={disabled}
      onClick={onClick}
      size="mini"
    >
      {children}
    </Button>
  );
}

export function Action({
  primary = false,
  ...props
}: ControlProps & { primary?: boolean }) {
  return (
    <ClientButton
      className={primary ? "action primary" : "action"}
      {...props}
    />
  );
}

export function Empty({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <View className="empty">
      <Text className="card-title">{title}</Text>
      <Text className="muted">{description}</Text>
      {children && <View className="actions">{children}</View>}
    </View>
  );
}

export function Failure({
  message,
  retry,
}: {
  message: string;
  retry?: () => void;
}) {
  return (
    <View className="failure">
      <Text ariaRole="alert" className="error-text">
        {message}
      </Text>
      {retry && <Action onClick={retry}>重试</Action>}
    </View>
  );
}
