import type { StoredThsMonth } from "@milo/contracts";

const unsafe = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}`<>[\]*|\\]/gu;
const sensitive =
  /(?:sk-|api[-_ ]?key|bearer\s|secret|password|token|账号|账户|密码|密钥|令牌|\d{9,}|[\w-]{32,})/iu;

export function textField(
  data: Pick<StoredThsMonth, "accounts">,
  value: string | null
) {
  if (!value) {
    return "未提供";
  }
  const containsAccount = data.accounts.some(({ externalId, name }) => {
    const id = externalId.slice(externalId.indexOf(":") + 1);
    return (
      value.includes(externalId) ||
      (id.length >= 4 && value.includes(id)) ||
      (name.length > 1 && value.includes(name))
    );
  });
  if (containsAccount || sensitive.test(value)) {
    return "含敏感信息，已隐藏";
  }
  return `\`${value.replace(unsafe, " ")}\``;
}
