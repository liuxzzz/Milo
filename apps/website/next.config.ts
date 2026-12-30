import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const config: NextConfig = {
  agentRules: false,
  basePath: process.env.SITE_BASE_PATH ?? "",
  devIndicators: false,
  output: "export",
  turbopack: { root: fileURLToPath(new URL("../..", import.meta.url)) },
};

export default config;
