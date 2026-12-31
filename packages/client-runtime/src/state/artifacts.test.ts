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
  assembleArtifactDocument,
  createArtifactEnvironmentAtoms,
  dismissArtifactProactiveOpen,
  jumpToLatestArtifactVersion,
  previousArtifactVersion,
  readArtifactPublishToolOutput,
  reopenArtifact,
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

  it("respects dismissal memory for proactive auto-open", () => {
    const v1 = makeHead("dash", 1);
    expect(shouldAutoOpenArtifact({ previousHeads: [], nextHead: v1, selection: undefined })).toBe(
      true,
    );
    const dismissed = dismissArtifactProactiveOpen(undefined);
    expect(shouldAutoOpenArtifact({ previousHeads: [], nextHead: v1, selection: dismissed })).toBe(
      false,
    );
    expect(
      shouldAutoOpenArtifact({
        previousHeads: [],
        nextHead: v1,
        selection: reopenArtifact(dismissed),
      }),
    ).toBe(true);
    expect(
      shouldAutoOpenArtifact({
        previousHeads: [v1],
        nextHead: makeHead("dash", 2),
        selection: undefined,
      }),
    ).toBe(false);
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

  it("parses artifact_publish tool outputs safely", () => {
    const parsed = readArtifactPublishToolOutput({
      artifact: {
        id: "sales-dash",
        version: 2,
        kind: "react",
        title: "Sales Dashboard",
        status: "updated",
        sizeBytes: 2400,
      },
    });
    expect(parsed?.id).toBe("sales-dash");
    expect(parsed?.version).toBe(2);
    expect(readArtifactPublishToolOutput({ other: true })).toBeNull();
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
