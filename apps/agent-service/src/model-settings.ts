import {
  type ModelSettings,
  modelListSchema,
  modelSettingsSchema,
} from "@milo/contracts";
import { z } from "zod";
import {
  readModelFile,
  type StoredModel,
  writeModelFile,
} from "./model-file.js";

export class ModelError extends Error {
  readonly status: number;
  constructor(status: number, options?: ErrorOptions) {
    super("Model configuration failed", options);
    this.status = status;
  }
}

const providerModels = z.object({
  data: z
    .array(z.object({ id: z.string() }))
    .min(1)
    .max(256),
});

function assertPrivateKey(models: string[], apiKey: string) {
  if (
    models.some(
      (id) => id === apiKey || (apiKey.length >= 8 && id.includes(apiKey))
    )
  ) {
    throw new ModelError(502);
  }
}

async function discover(
  apiKey: string,
  signal: AbortSignal,
  send: typeof fetch
) {
  const response = await send("https://api.deepseek.com/models", {
    headers: { authorization: `Bearer ${apiKey}` },
    redirect: "error",
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403) {
      throw new ModelError(422);
    }
    throw new ModelError(response.status === 429 ? 429 : 502);
  }
  const result = providerModels.parse(await response.json());
  const models = [...new Set(result.data.map(({ id }) => id))];
  assertPrivateKey(models, apiKey);
  return modelListSchema.parse({ models });
}

interface Session {
  close: () => Promise<unknown>;
}

interface Options<T extends Session> {
  createChat: (config: { apiKey: string; model: string }) => T;
  directory: string;
  fallback: { apiKey: string; model: string } | undefined;
  onCloseError: () => void;
  send?: typeof fetch;
}

export async function createModelSettings<T extends Session>(
  options: Options<T>
) {
  function createSlot(config: StoredModel) {
    const { apiKey, model, models } = config;
    assertPrivateKey(models, apiKey);
    const status = modelSettingsSchema.parse({
      configured: true,
      model,
      models,
    });
    const chat = options.createChat({ apiKey, model });
    return { apiKey, status, chat, running: new Set<Promise<unknown>>() };
  }

  const { fallback } = options;
  const initial =
    (await readModelFile(options.directory)) ??
    (fallback && { ...fallback, models: [fallback.model] });
  let current = initial && createSlot(initial);
  let writing: Promise<ModelSettings> | undefined;
  let stopped = false;
  const draining = new Set<Promise<unknown>>();

  // New turns immediately use the new instance. Old requests retain their
  // original instance until even their last tool call has settled.
  function retire(slot: typeof current) {
    if (!slot) {
      return;
    }
    const done = Promise.allSettled(slot.running)
      .then(() => slot.chat.close())
      .catch(options.onCloseError)
      .finally(() => draining.delete(done));
    draining.add(done);
  }

  function keyFor(key?: string) {
    const apiKey = key ?? current?.apiKey;
    if (!apiKey) {
      throw new ModelError(400);
    }
    return apiKey;
  }

  function list(apiKey: string | undefined, signal: AbortSignal) {
    return discover(keyFor(apiKey), signal, options.send ?? fetch);
  }

  async function replace(
    key: string | undefined,
    model: string,
    signal: AbortSignal
  ) {
    const apiKey = keyFor(key);
    const { models } = await list(apiKey, signal);
    if (!models.includes(model)) {
      throw new ModelError(412);
    }
    signal.throwIfAborted();
    const config = { apiKey, model, models };
    const next = createSlot(config);
    try {
      await writeModelFile(options.directory, config);
    } catch (error) {
      retire(next);
      throw new ModelError(500, { cause: error });
    }
    const previous = current;
    current = next;
    retire(previous);
    return next.status;
  }

  return {
    status(): ModelSettings {
      return current?.status ?? { configured: false, model: null, models: [] };
    },
    list,
    async save(apiKey: string | undefined, model: string, signal: AbortSignal) {
      if (stopped || writing) {
        throw new ModelError(stopped ? 503 : 409);
      }
      writing = replace(apiKey, model, signal);
      try {
        return await writing;
      } finally {
        writing = undefined;
      }
    },
    async use<R>(work: (chat: T | undefined) => Promise<R>) {
      if (stopped) {
        throw new ModelError(503);
      }
      const slot = current;
      const result = Promise.resolve().then(() => work(slot?.chat));
      slot?.running.add(result);
      try {
        return await result;
      } finally {
        slot?.running.delete(result);
      }
    },
    async close() {
      stopped = true;
      await writing?.catch(() => undefined);
      retire(current);
      current = undefined;
      await Promise.all(draining);
    },
  };
}
