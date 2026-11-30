"use client";

import { issuerKeySchema, type Mandate } from "@milo/contracts";
import { supportedIssuers } from "@milo/domain";
import type { ChangeEventHandler } from "react";

export type IssuerTarget = Pick<Mandate, "source" | "issuerId">;
export type OpenIssuerThesis = (
  issuer: IssuerTarget,
  trigger: HTMLButtonElement
) => void;
export const fieldClass =
  "border-input bg-background focus-visible:outline-ring mt-1.5 block min-h-12 w-full min-w-0 rounded-lg border px-3 py-2 text-base focus-visible:outline-2 focus-visible:outline-offset-2";

function issuerValue(issuer: IssuerTarget) {
  return `${issuer.source}:${issuer.issuerId}`;
}

export function initialIssuerChoice(issuer?: IssuerTarget | null) {
  if (!issuer) {
    return "";
  }
  const value = issuerValue(issuer);
  return supportedIssuers.some((item) => issuerValue(item) === value)
    ? value
    : "other";
}

export function resolveIssuer(choice: string, cik: FormDataEntryValue | null) {
  const known = supportedIssuers.find((item) => issuerValue(item) === choice);
  const parsed = issuerKeySchema.safeParse(
    known
      ? { source: known.source, issuerId: known.issuerId }
      : { source: "sec", issuerId: choice === "other" ? cik : null }
  );
  return parsed.success ? parsed.data : null;
}

export function IssuerPicker({
  id,
  value,
  onChange,
  label,
  initial,
}: {
  id: string;
  value: string;
  onChange: ChangeEventHandler<HTMLSelectElement>;
  label: string;
  initial?: IssuerTarget | null;
}) {
  return (
    <>
      <div>
        <label className="text-sm font-medium" htmlFor={`${id}-issuer`}>
          {label}
        </label>
        <select
          className={fieldClass}
          id={`${id}-issuer`}
          onChange={onChange}
          required
          value={value}
        >
          <option disabled value="">
            选择公司
          </option>
          {(["smic", "sec"] as const).map((source) => (
            <optgroup
              key={source}
              label={source === "smic" ? "公司官网" : "美国 SEC"}
            >
              {supportedIssuers
                .filter((item) => item.source === source)
                .map((item) => (
                  <option key={item.issuerId} value={issuerValue(item)}>
                    {item.name}
                  </option>
                ))}
              {source === "sec" && (
                <option value="other">其他公司（输入 SEC CIK）</option>
              )}
            </optgroup>
          ))}
        </select>
      </div>
      {value === "other" && (
        <div>
          <label className="text-sm font-medium" htmlFor={`${id}-cik`}>
            公司 CIK 编号
          </label>
          <input
            aria-describedby={`${id}-cik-help`}
            className={fieldClass}
            defaultValue={
              initial && initialIssuerChoice(initial) === "other"
                ? initial.issuerId
                : ""
            }
            id={`${id}-cik`}
            inputMode="numeric"
            maxLength={10}
            name="cik"
            pattern="[0-9]{1,10}"
            required
            type="text"
          />
          <p
            className="text-muted-foreground text-sm leading-6"
            id={`${id}-cik-help`}
          >
            填写 1–10 位数字。
            <a
              className="inline-flex min-h-11 items-center underline underline-offset-4"
              href="https://www.sec.gov/search-filings/cik-lookup"
              rel="noreferrer"
              target="_blank"
            >
              到 SEC 查询公司 CIK ↗
            </a>
          </p>
        </div>
      )}
    </>
  );
}
