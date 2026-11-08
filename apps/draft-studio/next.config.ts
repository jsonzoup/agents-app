import type { NextConfig } from "next";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

const appRoot = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(appRoot, "../..");
const traceExcludes = ["**/.next-*/**", "**/deepseek-harness/**", "**/[*]*/**"];
// Published Harness packages select native/worker entrypoints at runtime.
// Bundling those entrypoint branches makes webpack resolve unpublished TS.
const harnessPackages = Object.keys(JSON.parse(readFileSync(path.join(appRoot, "package.json"), "utf8")).dependencies).filter(name => name.startsWith("@deepseek-ai/"));

const nextConfig: NextConfig = {
  transpilePackages: ["@deepseek-ai/dsh-client-ui-primitives"],
  skipTrailingSlashRedirect: true,
  poweredByHeader: false,
  distDir: process.env.DRAFT_STUDIO_DIST_DIR || ".next",
  // PDF.js loads its worker relative to pdf.mjs. Bundling it relocates that
  // import into server/chunks, where pdf.worker.mjs does not exist.
  serverExternalPackages: ["pdfjs-dist", "kuzu-wasm", ...harnessPackages.filter(name => !name.includes("dsh-client-ui-primitives"))],
  outputFileTracingRoot: workspaceRoot,
  outputFileTracingExcludes: {
    "*": traceExcludes,
  },
  turbopack: {
    resolveAlias: {
      react: path.join(appRoot, "node_modules/react/index.js"),
      "react/jsx-runtime": path.join(
        appRoot,
        "node_modules/react/jsx-runtime.js",
      ),
      "react/jsx-dev-runtime": path.join(
        appRoot,
        "node_modules/react/jsx-dev-runtime.js",
      ),
    },
  },
  webpack(config) {
    if (process.env.DRAFT_STUDIO_BUILD_MINIFY === "0") config.optimization.minimize = false;
    // Next 15 applies output exclusions after its initial webpack trace.
    // Exclude tool installs and inferred wildcard data directories before traversal.
    for (const plugin of config.plugins ?? []) {
      if (plugin?.constructor?.name === "TraceEntryPointsPlugin") {
        plugin.traceIgnores = [...(plugin.traceIgnores ?? []), ...traceExcludes];
      }
    }
    config.resolve.alias = {
      ...config.resolve.alias,
      "react$": path.join(appRoot, "node_modules/react"),
      "react/jsx-runtime$": path.join(appRoot, "node_modules/react/jsx-runtime.js"),
      "react/jsx-dev-runtime$": path.join(appRoot, "node_modules/react/jsx-dev-runtime.js"),
    };
    return config;
  },
};

export default nextConfig;
