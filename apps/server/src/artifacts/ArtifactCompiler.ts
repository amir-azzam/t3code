import {
  ArtifactError,
  type ArtifactEdit,
  type ArtifactKind,
  type ArtifactVendorLib,
} from "@t3tools/contracts/artifact";
import {
  artifactVendorSlot,
  escapeInlineScript,
  hasMetaRefreshTag,
  injectArtifactDocumentCsp,
} from "@t3tools/shared/artifact";
import { injectHtmlRenderBootstrap } from "@t3tools/shared/htmlRender";
import * as Effect from "effect/Effect";

export const ARTIFACT_MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const ARTIFACT_ALLOWED_REACT_IMPORTS = new Set<string>([
  "react",
  "react-dom",
  "react-dom/client",
  "lucide-react",
  "recharts",
  "d3",
]);

const ALLOWED_IMPORTS_LABEL = "react, react-dom, react-dom/client, lucide-react, recharts, d3";

export interface CompiledArtifactOutput {
  readonly shellHtml?: string;
  readonly vendorLibs: ReadonlyArray<ArtifactVendorLib>;
}

/** Applies ordered search/replace edits to an existing artifact source string. */
export function applyArtifactEdits(
  source: string,
  edits: ReadonlyArray<ArtifactEdit>,
): Effect.Effect<string, ArtifactError> {
  return Effect.sync(() => {
    let current = source;
    for (let index = 0; index < edits.length; index++) {
      const edit = edits[index]!;
      const firstIndex = current.indexOf(edit.oldText);
      if (firstIndex === -1) {
        return {
          ok: false as const,
          detail: `Edit #${index + 1} failed: oldText was not found in the current artifact source.`,
        };
      }
      if (edit.replaceAll) {
        current = current.split(edit.oldText).join(edit.newText);
      } else {
        const secondIndex = current.indexOf(edit.oldText, firstIndex + edit.oldText.length);
        if (secondIndex !== -1) {
          return {
            ok: false as const,
            detail: `Edit #${index + 1} failed: oldText matched multiple locations. Include more surrounding lines or set replaceAll: true.`,
          };
        }
        current =
          current.slice(0, firstIndex) +
          edit.newText +
          current.slice(firstIndex + edit.oldText.length);
      }
    }
    return { ok: true as const, value: current };
  }).pipe(
    Effect.flatMap((result) =>
      result.ok
        ? Effect.succeed(result.value)
        : Effect.fail(new ArtifactError({ code: "invalid_request", detail: result.detail })),
    ),
  );
}

function parseStaticImportSpecifiers(code: string): ReadonlyArray<string> {
  const specs = new Set<string>();
  for (const match of code.matchAll(
    /(?:^|[\n;])\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g,
  )) {
    const spec = match[1];
    if (spec !== undefined) specs.add(spec);
  }
  return [...specs];
}

function extractTailwindCandidates(code: string): Array<string> {
  const matches = code.match(/[A-Za-z0-9_:\-[\]#/.%!@()+]+/g) ?? [];
  return [...new Set(matches)];
}

let cachedTailwindSheetsPromise: Promise<{
  readonly index: string;
  readonly preflight: string;
  readonly theme: string;
  readonly utilities: string;
}> | null = null;

function loadTailwindSheets() {
  if (cachedTailwindSheetsPromise === null) {
    cachedTailwindSheetsPromise = import("./runtimeAssets.generated.ts").then(
      (module) => module.ARTIFACT_TAILWIND_SHEETS,
    );
  }
  return cachedTailwindSheetsPromise;
}

// Create a fresh Tailwind v4 compiler per publish: reusing one instance accumulates candidates
// across publishes and leaks class names between threads.
async function compileTailwindCssForSource(source: string): Promise<string> {
  const [{ compile }, sheets] = await Promise.all([import("tailwindcss"), loadTailwindSheets()]);
  const compiler = await compile(sheets.index, {
    loadStylesheet: async (id: string) => {
      if (id === "./preflight.css") return { path: id, base: ".", content: sheets.preflight };
      if (id === "./theme.css") return { path: id, base: ".", content: sheets.theme };
      if (id === "./utilities.css") return { path: id, base: ".", content: sheets.utilities };
      throw new Error(`Unexpected Tailwind stylesheet import: ${id}`);
    },
  });
  return compiler.build(extractTailwindCandidates(source));
}

async function transpileReactSource(source: string): Promise<string> {
  const { transform } = await import("sucrase");
  return transform(source, {
    transforms: ["typescript", "jsx", "imports"],
    jsxRuntime: "classic",
    production: true,
  }).code;
}

function hasExternalResourceTag(html: string): string | null {
  const scriptMatch = /<script(?=[\s/>])[^>]*\bsrc\s*=\s*["']?\s*(https?:\/\/[^"'\s>]+)/i.exec(
    html,
  );
  if (scriptMatch) return scriptMatch[1] ?? "external script";
  const linkMatch =
    /<link(?=[\s/>])[^>]*\brel\s*=\s*["']?stylesheet["']?[^>]*\bhref\s*=\s*["']?\s*(https?:\/\/[^"'\s>]+)/i.exec(
      html,
    );
  if (linkMatch) return linkMatch[1] ?? "external stylesheet";
  return null;
}

function buildReactShellHtml(input: {
  readonly tailwindCss: string;
  readonly transpiledJs: string;
  readonly vendorLibs: ReadonlyArray<ArtifactVendorLib>;
}): string {
  const vendorSlots = input.vendorLibs.map((lib) => artifactVendorSlot(lib)).join("\n");
  const rawHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>${input.tailwindCss}</style>
<style>html,body{margin:0;padding:0;min-height:100vh}#root{min-height:100vh}</style>
</head>
<body>
<div id="root"></div>
${vendorSlots}
<script>
(function() {
  var require = function(id) {
    var mod = window.__T3_MODS__ && window.__T3_MODS__[id];
    if (!mod) throw new Error("Unsupported artifact module: " + id);
    return mod;
  };
  var React = require("react").default;
  var exports = {};
  var module = { exports: exports };
  try {
    ${escapeInlineScript(input.transpiledJs)}
  } catch (err) {
    document.getElementById("root").innerHTML = '<pre style="color:#f87171;padding:16px;white-space:pre-wrap;font-family:var(--font-mono)">' + String(err && err.stack ? err.stack : err) + '</pre>';
    return;
  }
  var exported = module.exports;
  var Comp = exported && exported.default;
  if (!Comp && exported) {
    var keys = Object.keys(exported);
    for (var i = 0; i < keys.length; i++) {
      var candidate = exported[keys[i]];
      if (typeof candidate === "function" && /^[A-Z]/.test(keys[i])) {
        Comp = candidate;
        break;
      }
    }
  }
  if (!Comp) {
    document.getElementById("root").innerHTML = '<pre style="color:#f87171;padding:16px;font-family:var(--font-mono)">Artifact must export a React component (export default function App() ...).</pre>';
    return;
  }
  class ErrorBoundary extends React.Component {
    constructor(props) { super(props); this.state = { error: null }; }
    static getDerivedStateFromError(error) { return { error: error }; }
    render() {
      if (this.state.error) {
        return React.createElement("pre", { style: { color: "#f87171", padding: "16px", whiteSpace: "pre-wrap", fontFamily: "var(--font-mono)" } }, String(this.state.error && this.state.error.stack ? this.state.error.stack : this.state.error));
      }
      return this.props.children;
    }
  }
  var ReactDOMClient = require("react-dom/client");
  ReactDOMClient.createRoot(document.getElementById("root")).render(
    React.createElement(ErrorBoundary, null, React.createElement(Comp))
  );
})();
</script>
</body>
</html>`;
  return injectArtifactDocumentCsp(injectHtmlRenderBootstrap(rawHtml));
}

function buildSvgShellHtml(svgSource: string): string {
  const rawHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;padding:16px;min-height:100vh;box-sizing:border-box;display:flex;align-items:center;justify-content:center;overflow:auto}svg{width:100%;height:auto;max-width:100%;max-height:calc(100vh - 32px)}</style>
</head>
<body>${svgSource}</body>
</html>`;
  return injectArtifactDocumentCsp(injectHtmlRenderBootstrap(rawHtml));
}

function buildMermaidShellHtml(mermaidSource: string): string {
  const rawHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;padding:20px;min-height:100vh;box-sizing:border-box;overflow:auto}#diagram-root{min-width:100%;display:flex;justify-content:center;align-items:flex-start}#diagram-root svg{max-width:none;height:auto;flex-shrink:0}</style>
</head>
<body>
<div id="diagram-root"></div>
${artifactVendorSlot("mermaid")}
<script>
(function() {
  var source = ${JSON.stringify(mermaidSource)};
  var root = document.getElementById("diagram-root");
  var mermaid = window.__T3_MODS__ && window.__T3_MODS__["mermaid"];
  var renderSeq = 0;
  async function renderForScheme() {
    if (!mermaid) return;
    var isDark = document.documentElement.classList.contains("dark") || getComputedStyle(document.documentElement).colorScheme !== "light";
    mermaid.initialize({ startOnLoad: false, theme: isDark ? "dark" : "default", securityLevel: "strict", flowchart: { useMaxWidth: false }, sequence: { useMaxWidth: false } });
    try {
      var res = await mermaid.render("t3-mermaid-" + (++renderSeq), source);
      root.innerHTML = res.svg;
    } catch (err) {
      root.innerHTML = '<pre style="color:#f87171;padding:16px;white-space:pre-wrap;font-family:var(--font-mono)">' + String(err) + '</pre>';
    }
  }
  renderForScheme();
  new MutationObserver(renderForScheme).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
})();
</script>
</body>
</html>`;
  return injectArtifactDocumentCsp(injectHtmlRenderBootstrap(rawHtml));
}

export const compileArtifactSource = Effect.fn("ArtifactCompiler.compile")(function* (input: {
  readonly kind: ArtifactKind;
  readonly source: string;
}) {
  const bytes = Buffer.byteLength(input.source, "utf8");
  if (bytes === 0) {
    return yield* new ArtifactError({
      code: "invalid_request",
      detail: "Artifact content must not be empty.",
    });
  }
  if (bytes > ARTIFACT_MAX_SOURCE_BYTES) {
    return yield* new ArtifactError({
      code: "invalid_request",
      detail: `Artifact source is ${(bytes / (1024 * 1024)).toFixed(2)} MiB; maximum is 2.00 MiB.`,
    });
  }

  switch (input.kind) {
    case "markdown":
    case "code":
      return { vendorLibs: [] } satisfies CompiledArtifactOutput;

    case "html": {
      if (hasMetaRefreshTag(input.source)) {
        return yield* new ArtifactError({
          code: "compile_error",
          detail:
            'HTML artifacts cannot include <meta http-equiv="refresh"> tags. Remove the refresh meta tag.',
        });
      }
      const externalUrl = hasExternalResourceTag(input.source);
      if (externalUrl !== null) {
        return yield* new ArtifactError({
          code: "compile_error",
          detail: `HTML artifacts run offline with strict CSP and cannot load external URL "${externalUrl}". Inline CSS/JS directly, or use kind: "react" with built-in libraries (${ALLOWED_IMPORTS_LABEL}).`,
        });
      }
      const shellHtml = injectArtifactDocumentCsp(injectHtmlRenderBootstrap(input.source));
      return { shellHtml, vendorLibs: [] } satisfies CompiledArtifactOutput;
    }

    case "svg": {
      if (!/<svg[\s>]/i.test(input.source)) {
        return yield* new ArtifactError({
          code: "compile_error",
          detail: "SVG artifact source must contain an <svg> root element.",
        });
      }
      if (hasMetaRefreshTag(input.source) || /<script[\s>]/i.test(input.source)) {
        return yield* new ArtifactError({
          code: "compile_error",
          detail:
            'SVG artifacts cannot contain <script> or meta refresh tags. Use kind: "html" or "react" for scripts.',
        });
      }
      return {
        shellHtml: buildSvgShellHtml(input.source),
        vendorLibs: [],
      } satisfies CompiledArtifactOutput;
    }

    case "mermaid": {
      return {
        shellHtml: buildMermaidShellHtml(input.source),
        vendorLibs: ["mermaid"],
      } satisfies CompiledArtifactOutput;
    }

    case "react": {
      const specs = parseStaticImportSpecifiers(input.source);
      const disallowed = specs.filter((spec) => !ARTIFACT_ALLOWED_REACT_IMPORTS.has(spec));
      if (disallowed.length > 0) {
        return yield* new ArtifactError({
          code: "compile_error",
          detail: `Unsupported React artifact import(s): ${disallowed.join(", ")}. Supported built-in libraries: ${ALLOWED_IMPORTS_LABEL}.`,
        });
      }

      const transpiledJs = yield* Effect.tryPromise({
        try: () => transpileReactSource(input.source),
        catch: (cause) =>
          new ArtifactError({
            code: "compile_error",
            detail: `Failed to transpile React TSX/JSX: ${cause instanceof Error ? cause.message : String(cause)}`,
            cause,
          }),
      });

      const tailwindCss = yield* Effect.tryPromise({
        try: () => compileTailwindCssForSource(input.source),
        catch: (cause) =>
          new ArtifactError({
            code: "compile_error",
            detail: `Failed to compile Tailwind CSS: ${cause instanceof Error ? cause.message : String(cause)}`,
            cause,
          }),
      });

      const vendorLibs: Array<ArtifactVendorLib> = ["react"];
      for (const lib of ["lucide-react", "recharts", "d3"] as const) {
        if (specs.includes(lib)) vendorLibs.push(lib);
      }

      return {
        shellHtml: buildReactShellHtml({ tailwindCss, transpiledJs, vendorLibs }),
        vendorLibs,
      } satisfies CompiledArtifactOutput;
    }
  }
});
