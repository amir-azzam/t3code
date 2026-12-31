#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import { build, type Plugin } from "esbuild";

class ArtifactRuntimeBuildError extends Schema.TaggedError<ArtifactRuntimeBuildError>()(
  "ArtifactRuntimeBuildError",
  {
    stage: Schema.Literals(["build", "tailwind", "check"]),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message() {
    return this.stage === "check"
      ? "Artifact runtime assets are stale. Run vp run artifact-runtime:generate."
      : `Artifact runtime ${this.stage} failed.`;
  }
}

const encodeTailwindSheets = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      index: Schema.String,
      preflight: Schema.String,
      theme: Schema.String,
      utilities: Schema.String,
    }),
  ),
);

const externalReactPlugin: Plugin = {
  name: "t3-artifact-external-react",
  setup(buildContext) {
    buildContext.onResolve({ filter: /^react$/ }, () => ({
      path: "react",
      namespace: "t3-artifact-ext",
    }));
    buildContext.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({
      path: "react/jsx-runtime",
      namespace: "t3-artifact-ext",
    }));
    buildContext.onResolve({ filter: /^react-dom$/ }, () => ({
      path: "react-dom",
      namespace: "t3-artifact-ext",
    }));
    buildContext.onResolve({ filter: /^react-dom\/client$/ }, () => ({
      path: "react-dom/client",
      namespace: "t3-artifact-ext",
    }));
    buildContext.onLoad({ filter: /.*/, namespace: "t3-artifact-ext" }, (args) => ({
      contents: `module.exports = window.__T3_MODS__[${JSON.stringify(args.path)}];`,
      loader: "js",
    }));
  },
};

async function bundleVendor(
  resolveDir: string,
  lib: string,
  entryCode: string,
  shareReact: boolean,
) {
  const result = await build({
    stdin: { contents: entryCode, resolveDir, loader: "js" },
    bundle: true,
    minify: true,
    format: "iife",
    target: "es2022",
    platform: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: shareReact ? [externalReactPlugin] : [],
    write: false,
  });
  const code = result.outputFiles[0]!.text.trim();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
  const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 12);
  return { lib, hash, code };
}

export const generateArtifactRuntime = Effect.fn("generateArtifactRuntime")(function* (
  check: boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scriptsDir = yield* path.fromFileUrl(new URL(".", import.meta.url));
  const outputPath = yield* path.fromFileUrl(
    new URL("../apps/server/src/artifacts/runtimeAssets.generated.ts", import.meta.url),
  );

  const vendors = yield* Effect.tryPromise({
    try: () =>
      Promise.all([
        bundleVendor(
          scriptsDir,
          "react",
          `
          import * as React from "react";
          import * as JsxRuntime from "react/jsx-runtime";
          import * as ReactDOM from "react-dom";
          import * as ReactDOMClient from "react-dom/client";
          window.__T3_MODS__ = window.__T3_MODS__ || {};
          window.__T3_MODS__["react"] = Object.assign({ __esModule: true, default: React }, React);
          window.__T3_MODS__["react/jsx-runtime"] = JsxRuntime;
          window.__T3_MODS__["react-dom"] = Object.assign({ __esModule: true, default: ReactDOM }, ReactDOM);
          window.__T3_MODS__["react-dom/client"] = Object.assign({ __esModule: true, default: ReactDOMClient }, ReactDOMClient);
          `,
          false,
        ),
        bundleVendor(
          scriptsDir,
          "lucide-react",
          `
          import * as Lucide from "lucide-react";
          window.__T3_MODS__ = window.__T3_MODS__ || {};
          window.__T3_MODS__["lucide-react"] = Object.assign({ __esModule: true, default: Lucide }, Lucide);
          `,
          true,
        ),
        bundleVendor(
          scriptsDir,
          "recharts",
          `
          import * as Recharts from "recharts";
          window.__T3_MODS__ = window.__T3_MODS__ || {};
          window.__T3_MODS__["recharts"] = Object.assign({ __esModule: true, default: Recharts }, Recharts);
          `,
          true,
        ),
        bundleVendor(
          scriptsDir,
          "d3",
          `
          import * as D3 from "d3";
          window.__T3_MODS__ = window.__T3_MODS__ || {};
          window.__T3_MODS__["d3"] = Object.assign({ __esModule: true, default: D3 }, D3);
          `,
          true,
        ),
        bundleVendor(
          scriptsDir,
          "mermaid",
          `
          import mermaid from "mermaid";
          window.__T3_MODS__ = window.__T3_MODS__ || {};
          window.__T3_MODS__["mermaid"] = mermaid;
          `,
          false,
        ),
      ]),
    catch: (cause) => new ArtifactRuntimeBuildError({ stage: "build", cause }),
  });

  const tailwindPkgDir = yield* Effect.try({
    try: () => path.dirname(new URL(import.meta.resolve("tailwindcss/package.json")).pathname),
    catch: (cause) => new ArtifactRuntimeBuildError({ stage: "tailwind", cause }),
  });

  const [twIndex, twPreflight, twTheme, twUtilities] = yield* Effect.all([
    fs.readFileString(path.join(tailwindPkgDir, "index.css")),
    fs.readFileString(path.join(tailwindPkgDir, "preflight.css")),
    fs.readFileString(path.join(tailwindPkgDir, "theme.css")),
    fs.readFileString(path.join(tailwindPkgDir, "utilities.css")),
  ]).pipe(Effect.mapError((cause) => new ArtifactRuntimeBuildError({ stage: "tailwind", cause })));

  const tailwindSheets = {
    index: `${twIndex}\n@custom-variant dark (&:where(.dark, .dark *));\n`,
    preflight: twPreflight,
    theme: twTheme,
    utilities: twUtilities,
  };

  const bundleMapEntries = vendors
    .map(
      (v) =>
        `  ${JSON.stringify(v.lib)}: { lib: ${JSON.stringify(v.lib)}, hash: ${JSON.stringify(v.hash)}, code: ${JSON.stringify(v.code)} },`,
    )
    .join("\n");

  const encodedTailwindSheets = yield* encodeTailwindSheets(tailwindSheets).pipe(
    Effect.mapError((cause) => new ArtifactRuntimeBuildError({ stage: "tailwind", cause })),
  );

  const output = [
    "// Generated by vp run artifact-runtime:generate. Do not edit by hand.",
    'import type { ArtifactVendorLib } from "@t3tools/contracts/artifact";',
    'import type { ArtifactVendorBundle } from "./ArtifactRuntimeAssets.ts";',
    "",
    "export const ARTIFACT_VENDOR_BUNDLES: Readonly<Record<ArtifactVendorLib, ArtifactVendorBundle>> = {",
    bundleMapEntries,
    "};",
    "",
    `export const ARTIFACT_TAILWIND_SHEETS = ${encodedTailwindSheets} as const;`,
    "",
  ].join("\n");

  if ((yield* fs.exists(outputPath)) && (yield* fs.readFileString(outputPath)) === output) {
    return;
  }
  if (check) {
    return yield* new ArtifactRuntimeBuildError({ stage: "check" });
  }
  yield* fs.writeFileString(outputPath, output);
});

const command = Command.make(
  "generate-artifact-runtime",
  { check: Flag.Boolean("check").pipe(Flag.withDefault(false)) },
  ({ check }) => generateArtifactRuntime(check),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
