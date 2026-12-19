import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const workspaceRoot = fileURLToPath(new URL("../..", import.meta.url));

const nextConfig: NextConfig = {
  agentRules: false,
  allowedDevOrigins: ["127.0.0.1"],
  logging: {
    incomingRequests: {
      // The callback carries authorization codes; thesis URLs identify companies the owner researches.
      ignore: [/^\/api\/ledger\/callback/u, /^\/api\/theses(?:[/?]|$)/u],
    },
  },
  output: "standalone",
  outputFileTracingRoot: workspaceRoot,
  poweredByHeader: false,
  redirects() {
    return Promise.resolve([
      { source: "/app", destination: "/", permanent: false },
      { source: "/app/index.html", destination: "/", permanent: false },
      ...["/chat", "/research", "/theses", "/reviews", "/settings"].map(
        (source) => ({ source, destination: "/", permanent: true })
      ),
    ]);
  },
  turbopack: {
    root: workspaceRoot,
  },
};

export default nextConfig;
