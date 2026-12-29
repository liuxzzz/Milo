import { existsSync } from "node:fs";
export function localWebOrigin() {
  const origin = URL.parse(
    process.env.MILO_WEB_URL || `http://127.0.0.1:${process.env.PORT || "3000"}`
  );
  const compose =
    origin?.origin === "http://web:3000" && existsSync("/.dockerenv");
  if (
    !origin ||
    origin.username ||
    origin.password ||
    !["http:", "https:"].includes(origin.protocol) ||
    !(compose || ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname))
  ) {
    return null;
  }
  return origin;
}
