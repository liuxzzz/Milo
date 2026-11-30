import { z } from "zod";

export const chatBodyLimit = 64 * 1024;
export const chatRequestIdHeader = "x-milo-chat-request-id";
export const chatRequestIdSchema = z.uuid();
const content = z.string().trim().min(1).max(4000);
const chatMessage = z.discriminatedUnion("role", [
  z.strictObject({ role: z.literal("user"), content }),
  z.strictObject({ role: z.literal("assistant"), content }),
]);
export const chatRequestSchema = z.strictObject({
  messages: z
    .array(chatMessage)
    .min(1)
    .max(24)
    .refine((messages) => messages.at(-1)?.role === "user"),
});
export const chatResponseSchema = z.strictObject({
  text: z.string().trim().min(1).max(16_000),
});
export type ChatRequest = z.infer<typeof chatRequestSchema>;
export type ChatResponse = z.infer<typeof chatResponseSchema>;
