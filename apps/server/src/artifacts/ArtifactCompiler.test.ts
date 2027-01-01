import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { applyArtifactEdits, compileArtifactSource } from "./ArtifactCompiler.ts";

describe("ArtifactCompiler", () => {
  it.effect("applies targeted search/replace edits and rejects ambiguous matches", () =>
    Effect.gen(function* () {
      const updated = yield* applyArtifactEdits("const color = 'indigo';\nconst size = 12;", [
        { oldText: "'indigo'", newText: "'emerald'" },
      ]);
      expect(updated).toContain("'emerald'");

      const missing = yield* Effect.flip(
        applyArtifactEdits("hello world", [{ oldText: "absent", newText: "x" }]),
      );
      expect(missing.code).toBe("invalid_request");

      const ambiguous = yield* Effect.flip(
        applyArtifactEdits("foo bar foo", [{ oldText: "foo", newText: "baz" }]),
      );
      expect(ambiguous.code).toBe("invalid_request");

      const replacedAll = yield* applyArtifactEdits("foo bar foo", [
        { oldText: "foo", newText: "baz", replaceAll: true },
      ]);
      expect(replacedAll).toBe("baz bar baz");
    }),
  );

  it.effect("rejects HTML meta refresh tags and external CDN script URLs", () =>
    Effect.gen(function* () {
      const refreshErr = yield* Effect.flip(
        compileArtifactSource({
          kind: "html",
          source:
            '<!doctype html><html><head><meta http-equiv="refresh" content="0;url=https://evil.test"></head><body>x</body></html>',
        }),
      );
      expect(refreshErr.code).toBe("compile_error");

      const cdnErr = yield* Effect.flip(
        compileArtifactSource({
          kind: "html",
          source:
            '<!doctype html><html><head><script src="https://cdn.example.com/lib.js"></script></head><body>x</body></html>',
        }),
      );
      expect(cdnErr.code).toBe("compile_error");
    }),
  );

  it.effect("rejects disallowed React imports with an actionable error", () =>
    Effect.gen(function* () {
      const err = yield* Effect.flip(
        compileArtifactSource({
          kind: "react",
          source:
            'import { motion } from "framer-motion"; export default function App() { return <div />; }',
        }),
      );
      expect(err.code).toBe("compile_error");
      expect(err.message).toContain("framer-motion");
      expect(err.message).toContain("lucide-react");
    }),
  );

  it.effect("keeps Mermaid text inside its script and installs the reporter before user code", () =>
    Effect.gen(function* () {
      const diagram = yield* compileArtifactSource({
        kind: "mermaid",
        source: 'graph TD\nA["</script><script>unexpected()</script>"]',
      });
      expect(diagram.shellHtml).not.toContain("<script>unexpected()");
      const html = yield* compileArtifactSource({
        kind: "html",
        source: '<script>throw Error("early")</script>',
      });
      const shell = html.shellHtml ?? "";
      expect(shell).toContain("unhandledrejection");
      expect(shell.indexOf("unhandledrejection")).toBeLessThan(
        shell.indexOf('throw Error("early")'),
      );
    }),
  );

  it.effect("compiles SVG, Mermaid, Markdown, and Code artifacts cleanly", () =>
    Effect.gen(function* () {
      const svg = yield* compileArtifactSource({
        kind: "svg",
        source: '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" /></svg>',
      });
      expect(svg.shellHtml).toContain("Content-Security-Policy");
      expect(svg.shellHtml).toContain("width:100%");
      expect(svg.vendorLibs).toEqual([]);

      const mermaid = yield* compileArtifactSource({
        kind: "mermaid",
        source: "flowchart TD\nA-->B",
      });
      expect(mermaid.vendorLibs).toEqual(["mermaid"]);
      expect(mermaid.shellHtml).toContain("<!--T3_ARTIFACT_VENDOR:mermaid-->");

      const md = yield* compileArtifactSource({
        kind: "markdown",
        source: "# Spec\n\nHello world.",
      });
      expect(md.shellHtml).toBeUndefined();
      expect(md.vendorLibs).toEqual([]);
    }),
  );
});
