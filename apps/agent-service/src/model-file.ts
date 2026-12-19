import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { modelListSchema, saveModelSchema } from "@milo/contracts";
import type { z } from "zod";

const storedModel = saveModelSchema.required().extend(modelListSchema.shape);
export type StoredModel = z.infer<typeof storedModel>;

const filename = "deepseek.json";

// Refuse symlinks and shared paths. Never change permissions on an arbitrary
// existing directory supplied by the operator.
async function assertPrivate(path: string, directory: boolean) {
  const stats = await lstat(path);
  if (
    !(directory ? stats.isDirectory() : stats.isFile()) ||
    (process.getuid &&
      // biome-ignore lint/suspicious/noBitwiseOperators: Check POSIX group and other permissions.
      (stats.uid !== process.getuid() || (stats.mode & 0o077) !== 0))
  ) {
    throw new Error("Unsafe model settings path");
  }
}

export async function readModelFile(directory: string) {
  const path = join(directory, filename);
  try {
    await assertPrivate(directory, true);
    await assertPrivate(path, false);
    const result = storedModel.safeParse(
      JSON.parse(await readFile(path, "utf8"))
    );
    if (!(result.success && result.data.models.includes(result.data.model))) {
      throw new Error("Invalid saved model settings");
    }
    return result.data;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return;
    }
  }
  // JSON diagnostics can contain fragments of the key.
  throw new Error("Invalid agent service configuration: MILO_MODEL_DIR");
}

export async function writeModelFile(directory: string, config: StoredModel) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await assertPrivate(directory, true);
  const temp = join(directory, `.${randomUUID()}.tmp`);
  const handle = await open(temp, "wx", 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(config));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, join(directory, filename));
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}
