import { z } from "zod";

export const modelBodyLimit = 4096;
const apiKey = z
  .string()
  .trim()
  .min(1)
  .max(1024)
  .regex(/^[!-~]+$/u);
const model = z
  .string()
  .max(150)
  .regex(/^(?!sk-)[a-z0-9][a-z0-9._:/-]*$/iu);
const models = z.array(model).max(256);

export const verifyModelSchema = z.strictObject({ apiKey: apiKey.optional() });
export const saveModelSchema = verifyModelSchema.extend({ model });
export const modelListSchema = z.strictObject({ models: models.min(1) });
export const modelSettingsSchema = z
  .strictObject({ configured: z.boolean(), model: model.nullable(), models })
  .refine((value) =>
    value.configured
      ? value.model !== null && value.models.includes(value.model)
      : value.model === null && value.models.length === 0
  );
export type ModelSettings = z.infer<typeof modelSettingsSchema>;
export type ModelList = z.infer<typeof modelListSchema>;

const errors: Partial<Record<number, string>> = {
  400: "请填写有效的 DeepSeek API Key，并检查模型设置。",
  401: "请检查本机 Web 和 Agent 的连接密钥。",
  403: "请在主机上打开 Milo 的模型设置。",
  405: "不支持此操作。",
  409: "模型设置正在保存，请稍后再试。",
  412: "所选模型已不可用，请重新获取模型列表。",
  413: "模型设置内容过长。",
  415: "请使用 JSON 发送模型设置。",
  422: "DeepSeek 未接受此 API Key，请核对密钥和访问权限。",
  429: "DeepSeek 请求过于频繁，请稍后再试。",
  500: "无法保存模型设置，请检查本机密钥目录及其权限。",
  503: "无法连接本机 Agent，请检查服务和连接密钥。",
  504: "获取模型列表超时，请稍后再试。",
};
export function modelErrorMessage(status: number) {
  return errors[status] ?? "暂时无法获取 DeepSeek 模型列表，请稍后再试。";
}
