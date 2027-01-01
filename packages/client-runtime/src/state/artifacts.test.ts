import * as NodeVM from "node:vm";
import {
  ARTIFACT_RUNTIME_ERROR_MESSAGE_TYPE,
  injectArtifactRuntimeErrorReporter,
  injectArtifactDocumentCsp,
  parseArtifactRuntimeErrorMessage,
  parseUnifiedDiffLines,
  computeArtifactViewportFrame,
} from "@t3tools/shared/artifact";
import { describe, expect, it } from "@effect/vitest";
import {
  ARTIFACT_MAX_SOURCE_BYTES,
  type ArtifactHead,
  type ThreadArtifactSourceInput,
} from "@t3tools/contracts/artifact";
import { ArtifactId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { AVAILABLE_CONNECTION_STATE, BearerConnectionTarget } from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  artifactShareAddresses,
  artifactWebViewHtml,
  parseArtifactWebViewError,
  reachableArtifactShareUrls,
  assembleArtifactDocument,
  createArtifactEnvironmentAtoms,
  buildArtifactErrorFixDraft,
  jumpToLatestArtifactVersion,
  previousArtifactVersion,
  resolveSelectedArtifactVersion,
  resolveArtifactComparisonRange,
  resolveArtifactView,
  selectArtifactVersion,
  shouldAutoOpenArtifact,
} from "./artifacts.ts";

function makeHead(id: string, version: number, hiddenAt: string | null = null): ArtifactHead {
  const threadId = ThreadId.make("thread-1");
  return {
    id: ArtifactId.make(id),
    threadId,
    versionCount: version,
    hiddenAt,
    latest: {
      artifactId: ArtifactId.make(id),
      version,
      kind: "react",
      title: "Dashboard",
      sourceAttachmentId: `att-src-${version}`,
      documentAttachmentId: `att-doc-${version}`,
      vendorLibs: ["react"],
      sizeBytes: 1024,
      sourceThreadId: threadId,
      runId: null,
      anchorRunId: null,
      createdAt: `2026-12-30T00:00:0${version}.000Z`,
    },
  };
}

describe("client-runtime/state/artifacts", () => {
  it("tracks follow-latest vs pinned version and newerVersionAvailable pill", () => {
    const headV2 = makeHead("dash", 2);
    const initial = resolveArtifactView(headV2, undefined);
    expect(initial.selectedVersion).toBe(2);
    expect(initial.isPinnedToOlder).toBe(false);
    expect(initial.newerVersionAvailable).toBeNull();

    const pinned = selectArtifactVersion(undefined, 1, 2);
    const resolvedPinned = resolveArtifactView(makeHead("dash", 3), pinned);
    expect(resolvedPinned.selectedVersion).toBe(1);
    expect(resolvedPinned.isPinnedToOlder).toBe(true);
    expect(resolvedPinned.newerVersionAvailable).toBe(3);

    const jumped = jumpToLatestArtifactVersion(pinned);
    expect(resolveArtifactView(makeHead("dash", 3), jumped).selectedVersion).toBe(3);
  });

  it("only opens new visible artifacts", () => {
    const v1 = makeHead("dash", 1);
    expect(shouldAutoOpenArtifact({ previousHeads: [], nextHead: v1 })).toBe(true);
    expect(shouldAutoOpenArtifact({ previousHeads: [v1], nextHead: makeHead("dash", 2) })).toBe(
      false,
    );
    expect(
      shouldAutoOpenArtifact({ previousHeads: [], nextHead: makeHead("dash", 1, "hidden") }),
    ).toBe(false);
  });

  it("keeps loopback addresses local even if the server labels them as public", () => {
    const local = {
      reach: "connect" as const,
      url: "http://127.0.0.2:3000/shared-artifact#secret",
    };
    const lan = { reach: "lan" as const, url: "http://192.168.1.2:3000/shared-artifact#secret" };
    expect(artifactShareAddresses([local])[0]).toMatchObject({
      host: "127.0.0.2:3000",
      reach: "local",
    });
    expect(reachableArtifactShareUrls([local, lan])).toEqual([
      { ...lan, host: "192.168.1.2:3000" },
    ]);
  });

  it("finds previous version for diffing", () => {
    const versions = [makeHead("dash", 1).latest, makeHead("dash", 3).latest];
    expect(previousArtifactVersion(versions, 3)).toBe(1);
    expect(previousArtifactVersion(versions, 1)).toBeNull();
  });

  it("assembles shell HTML with host-origin cached vendor chunks once per hash", async () => {
    let fetches = 0;
    const fetcher = {
      fetchText: async () => {
        fetches += 1;
        return "window.__T3_MODS__={react:{}};";
      },
    };
    const doc = {
      threadId: ThreadId.make("thread-1"),
      artifactId: ArtifactId.make("dash"),
      version: 1,
      kind: "react" as const,
      title: "Dash",
      shellHtml: "<html><!--T3_ARTIFACT_VENDOR:react--></html>",
      vendorAssets: [
        {
          lib: "react" as const,
          hash: "abc123456789",
          url: "/api/artifact-runtime/abc123456789/react.js",
        },
      ],
    };

    const html1 = await assembleArtifactDocument({
      document: doc,
      resolveUrl: (u) => `https://host.test${u}`,
      fetcher,
    });
    const html2 = await assembleArtifactDocument({
      document: doc,
      resolveUrl: (u) => `https://host.test${u}`,
      fetcher,
    });
    expect(html1).toContain("<script>window.__T3_MODS__={react:{}};</script>");
    expect(html2).toBe(html1);
    expect(fetches).toBe(1);
  });

  it("uses pinned metadata even when kind and language changed", () => {
    const head = makeHead("dash", 3);
    const old = {
      ...makeHead("dash", 1).latest,
      kind: "code" as const,
      language: "py",
      title: "Script",
      note: "First",
    };
    expect(resolveSelectedArtifactVersion(head, [old], 1)).toEqual(old);
    expect(resolveSelectedArtifactVersion(head, [], 1)).toBeNull();
    expect(resolveSelectedArtifactVersion(head, [], 3)).toEqual(head.latest);
  });

  it("compares any two versions and drops stale or identical endpoints", () => {
    const versions = [4, 2, 1].map((v) => makeHead("dash", v).latest);
    expect(resolveArtifactComparisonRange(versions, 4, 1, 4)).toEqual({
      fromVersion: 1,
      toVersion: 4,
    });
    expect(resolveArtifactComparisonRange(versions, 4, 4, 1)).toEqual({
      fromVersion: 4,
      toVersion: 1,
    });
    expect(resolveArtifactComparisonRange(versions, 4, 3, 9)).toEqual({
      fromVersion: 2,
      toVersion: 4,
    });
    expect(resolveArtifactComparisonRange(versions, 2, 2, null)).toEqual({
      fromVersion: 1,
      toVersion: 2,
    });
    expect(resolveArtifactComparisonRange(versions, 1, null, null)).toBeNull();
  });

  it("delivers startup errors and rejected promises through the mobile WebView bridge", () => {
    const messages: string[] = [];
    const listeners = new Map<string, (event: unknown) => void>();
    const page = {
      ReactNativeWebView: { postMessage: (data: string) => messages.push(data) },
      addEventListener: (type: string, listener: (event: unknown) => void) =>
        listeners.set(type, listener),
      postMessage: (data: unknown, _targetOrigin: string) =>
        listeners.get("message")?.({ source: page, data }),
    };
    const html = artifactWebViewHtml(
      injectArtifactDocumentCsp(
        injectArtifactRuntimeErrorReporter(
          '<!doctype html><script>window.__t3ReportArtifactError({message:"First render",stack:"at App"});</script>',
        ),
      ),
    );
    const context = NodeVM.createContext({ window: Object.assign(page, { parent: page }) });
    for (const [, code] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      NodeVM.runInContext(code!, context);
    }
    listeners.get("error")?.({ message: "Script failed" });
    listeners.get("unhandledrejection")?.({ reason: "Promise failed" });
    page.postMessage({ type: "theme" }, "*");
    expect(messages.map(parseArtifactWebViewError)).toEqual([
      { message: "First render", stack: "at App" },
      { message: "Script failed", stack: "" },
      { message: "Promise failed", stack: "" },
    ]);
    expect(parseArtifactWebViewError("not JSON")).toBeNull();
    expect(parseArtifactWebViewError('{"type":"theme"}')).toBeNull();
  });

  it("bounds untrusted preview diagnostics and prepares a versioned draft", () => {
    const data = {
      type: ARTIFACT_RUNTIME_ERROR_MESSAGE_TYPE,
      message: "m".repeat(501),
      stack: "s".repeat(1501),
    };
    for (const malformed of [
      null,
      [],
      {},
      { ...data, type: "other" },
      { ...data, message: " \0 " },
      { ...data, stack: 1 },
      { ...data, extra: true },
    ]) {
      expect(parseArtifactRuntimeErrorMessage(malformed)).toBeNull();
    }
    const error = parseArtifactRuntimeErrorMessage(data)!;
    expect(error.message).toHaveLength(500);
    expect(error.stack).toHaveLength(1500);
    const draft = buildArtifactErrorFixDraft({
      environmentId: EnvironmentId.make("local"),
      threadId: ThreadId.make("t"),
      artifactId: ArtifactId.make("dash"),
      version: 2,
      kind: "react",
      title: "Dashboard",
      error,
    });
    expect(draft.context).toMatchObject({
      artifactVersion: 2,
      artifactId: "dash",
      environmentId: "local",
      threadId: "t",
      artifactKind: "react",
    });
    expect(draft.text).toContain(error.message);
    expect(draft.text).toContain(error.stack);

    // Strips hidden Unicode tag and zero-width characters and drops ResizeObserver loop noise
    const hiddenPayload = {
      type: ARTIFACT_RUNTIME_ERROR_MESSAGE_TYPE,
      message: "Boom\u200B\u200C\u200D\u{E0048}\u{E0049}!",
      stack: "at App\uFEFF\u{E0041}",
    };
    expect(parseArtifactRuntimeErrorMessage(hiddenPayload)).toEqual({
      message: "Boom!",
      stack: "at App",
    });
    expect(
      parseArtifactRuntimeErrorMessage({
        type: ARTIFACT_RUNTIME_ERROR_MESSAGE_TYPE,
        message: "ResizeObserver loop completed with undelivered notifications.",
        stack: "",
      }),
    ).toBeNull();
  });

  it("tracks both sides across hunks without treating code as file headers", () => {
    expect(
      parseUnifiedDiffLines("--- a\n+++ b\n@@ -1 +2 @@\n---n;\n+++n;\n@@ -8 +9 @@\n x\n").map(
        (line) => [line.kind, line.oldLine, line.newLine],
      ),
    ).toEqual([
      ["hunk", null, null],
      ["deletion", 1, null],
      ["addition", null, 2],
      ["hunk", null, null],
      ["context", 8, 9],
    ]);
    expect(computeArtifactViewportFrame("tablet", 384, 500)).toEqual({
      width: 768,
      height: 1000,
      scale: 0.5,
    });
    expect(computeArtifactViewportFrame("mobile", 800, 500)).toEqual({
      width: 390,
      height: 500,
      scale: 1,
    });
  });
});

describe("artifact queries", () => {
  it.effect("refetches version history on publish and reads whole sources", () =>
    Effect.gen(function* () {
      const environmentId = EnvironmentId.make("artifact-environment");
      const threadId = ThreadId.make("thread-1");
      const artifactId = ArtifactId.make("dash");
      const heads = yield* Queue.unbounded<number>();
      let published = 1;
      const sourceInputs: ThreadArtifactSourceInput[] = [];
      const client = {
        [WS_METHODS.threadArtifactsSubscribe]: () =>
          Stream.fromQueue(heads).pipe(
            Stream.map((version) => ({ threadId, artifacts: [makeHead("dash", version)] })),
          ),
        [WS_METHODS.threadArtifactsVersions]: () =>
          Effect.sync(() => ({
            threadId,
            artifactId,
            versions: Array.from(
              { length: published },
              (_, index) => makeHead("dash", published - index).latest,
            ),
            hasMore: false,
          })),
        [WS_METHODS.threadArtifactsReadSource]: (input: ThreadArtifactSourceInput) =>
          Effect.sync(() => {
            sourceInputs.push(input);
            return { content: "" };
          }),
      };
      const supervisor = {
        target: new BearerConnectionTarget({ environmentId, label: "Test", connectionId: "test" }),
        session: yield* SubscriptionRef.make(Option.some({ client } as unknown as RpcSession)),
        state: yield* SubscriptionRef.make({
          ...AVAILABLE_CONNECTION_STATE,
          phase: "connected" as const,
        }),
      } as EnvironmentSupervisor.EnvironmentSupervisor["Service"];
      const environmentRegistry = {
        run: (_, effect) =>
          Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        followStream: (_, stream) =>
          Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      } as EnvironmentRegistry.EnvironmentRegistry["Service"];
      const atoms = createArtifactEnvironmentAtoms(
        Atom.runtime(Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry)),
      );
      const registry = AtomRegistry.make();
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));

      const versions = atoms.versionsQuery({ environmentId, input: { threadId, artifactId } });
      const seen = () =>
        AtomRegistry.toStream(registry, versions).pipe(
          Stream.filterMap((result) =>
            result._tag === "Success" && !result.waiting
              ? Result.succeed(result.value.versions.length)
              : Result.failVoid,
          ),
        );
      yield* AtomRegistry.mount(registry, versions);
      yield* Queue.offer(heads, 1);
      expect(yield* seen().pipe(Stream.take(1), Stream.runCollect)).toEqual([1]);

      for (const version of [2, 3]) {
        published = version;
        yield* Queue.offer(heads, version);
        expect(
          yield* seen().pipe(
            Stream.filter((length) => length === version),
            Stream.runHead,
          ),
        ).toEqual(Option.some(version));
      }

      yield* AtomRegistry.getResult(
        registry,
        atoms.readSourceQuery({ environmentId, input: { threadId, artifactId } }),
        { suspendOnWaiting: true },
      );
      expect(sourceInputs.map((input) => input.limit)).toEqual([ARTIFACT_MAX_SOURCE_BYTES]);
    }),
  );
});
