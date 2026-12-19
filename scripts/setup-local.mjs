import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const template = await readFile(
  new URL("../.env.example", import.meta.url),
  "utf8"
);
const password = randomBytes(24).toString("hex");
const marker = /^MILO_CHAT_TOKEN=$/mu;
if (!marker.test(template)) {
  throw new Error("Missing chat token field in .env.example.");
}
try {
  await writeFile(
    new URL("../.env", import.meta.url),
    template
      .replaceAll("milo_local", password)
      .replace(marker, `MILO_CHAT_TOKEN=${randomBytes(32).toString("hex")}`),
    { flag: "wx", mode: 0o600 }
  );
  process.stdout.write(
    "已创建本机 .env 并生成数据库密码与服务间密钥。运行 docker compose up --build -d --wait 启动。\n"
  );
} catch (error) {
  if (error.code !== "EEXIST") {
    throw error;
  }
  process.stdout.write("已保留现有 .env。请确认已设置 MILO_CHAT_TOKEN。\n");
}
