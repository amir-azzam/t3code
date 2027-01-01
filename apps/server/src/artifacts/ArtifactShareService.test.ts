import * as NodeOS from "node:os";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { CloudManagedEndpointRuntime } from "../cloud/ManagedEndpointRuntime.ts";
import * as ServerConfig from "../config.ts";
import * as DirectEndpoints from "../environment/DirectEndpoints.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ArtifactService from "./ArtifactService.ts";
import * as ArtifactShareService from "./ArtifactShareService.ts";

const threadId = ThreadId.make("thread-share");
const otherThreadId = ThreadId.make("thread-import");

const layerConnect = Layer.succeed(
  CloudManagedEndpointRuntime,
  CloudManagedEndpointRuntime.of({
    applyConfig: () => Effect.succeed({ status: "disabled" }),
    inspectConnector: Effect.succeed({
      pid: 1,
      readyConnections: 1,
      hostname: "env.t3.test",
      origin: null,
      protocol: "http2",
      connectedOrConfiguredAt: Effect.succeed(0),
      tunnelChanged: Effect.succeed(false),
    }),
    readinessChanged: Stream.empty,
    recoveryRequests: Stream.empty,
    requestRecovery: () => Effect.void,
    restartConnector: () => Effect.succeed(false),
    tunnelConnected: Stream.empty,
    tunnelWanted: Stream.empty,
    withLinkStateLock: (effect) => effect,
  }),
);
const tailnet = [{ kind: "tailnet" as const, httpBaseUrl: "http://100.64.0.1:3773/" }];
const layerEndpoints = Layer.succeed(
  DirectEndpoints.DirectEndpoints,
  DirectEndpoints.DirectEndpoints.of({
    resolveAvailable: () => Effect.succeed(tailnet),
    resolve: () => Effect.succeed(tailnet),
    subscribeChanges: Effect.succeed(Stream.empty),
  }),
);

const makeTestLayer = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-artifact-share-test-" });
  const layerConfig = ServerConfig.layerTest(NodeOS.tmpdir(), tempDir).pipe(
    Layer.provide(NodeServices.layer),
  );
  return ArtifactShareService.layer.pipe(
    Layer.provideMerge(ArtifactService.layer),
    Layer.provide(layerConnect),
    Layer.provide(layerEndpoints),
    Layer.provide(ServerSecretStore.layer),
    Layer.provideMerge(
      Sqlite.layerMemory.pipe(Layer.provide(NodeServices.layer), Layer.provide(layerConfig)),
    ),
    Layer.provideMerge(layerConfig),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
});

const insertThread = Effect.fn(function* (id: ThreadId) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO orchestration_v2_projection_threads (
      thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
      created_at, updated_at, payload_json
    ) VALUES (
      ${id}, 'project', 'Thread', 'codex', 'full-access', 'default',
      '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '{}'
    )
  `;
});

const runWithShares = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    | ArtifactShareService.ArtifactShareService
    | ArtifactService.ArtifactService
    | SqlClient.SqlClient
  >,
) =>
  Effect.gen(function* () {
    const layer = yield* makeTestLayer;
    return yield* Effect.andThen(insertThread(threadId), effect).pipe(Effect.provide(layer));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const publish = Effect.fn(function* (content: string, id?: string) {
  const artifacts = yield* ArtifactService.ArtifactService;
  return yield* artifacts.publish({
    threadId,
    id,
    kind: "markdown",
    title: "Quarterly report",
    note: "private note",
    content,
    allowLocalPath: false,
  });
});

describe("ArtifactShareService", () => {
  it.effect("keeps one link across versions and serves only public fields", () =>
    runWithShares(
      Effect.gen(function* () {
        const shares = yield* ArtifactShareService.ArtifactShareService;
        const { head } = yield* publish("# v1");
        const first = yield* shares.create({ threadId, artifactId: head.id, version: 1 });
        expect(first.urls.map((entry) => entry.reach)).toEqual(["connect", "tailnet", "local"]);
        expect(first.urls[0]?.url).toBe(`https://env.t3.test/shared-artifact#${first.token}`);
        expect(yield* shares.readPublic(first.token)).toEqual({
          title: "Quarterly report",
          kind: "markdown",
          version: 1,
          content: "# v1",
          vendorAssets: [],
        });

        yield* publish("# v2", head.id);
        const updated = yield* shares.create({ threadId, artifactId: head.id, version: 2 });
        expect(updated.token).toBe(first.token);
        expect((yield* shares.readPublic(first.token)).content).toBe("# v2");
        expect((yield* shares.list).shares.map((share) => share.version)).toEqual([2]);
      }),
    ),
  );

  it.effect("reads an existing link without moving its version or expiry", () =>
    runWithShares(
      Effect.gen(function* () {
        const shares = yield* ArtifactShareService.ArtifactShareService;
        const artifacts = yield* ArtifactService.ArtifactService;
        const { head } = yield* publish("# v1");
        const created = yield* shares.create({ threadId, artifactId: head.id, version: 1 });
        yield* publish("# v2", head.id);
        yield* TestClock.adjust("10 days");

        const read = yield* shares.getUrls({ shareId: created.share.shareId });
        expect(read).toEqual(created);
        expect((yield* shares.readPublic(created.token)).content).toBe("# v1");

        yield* artifacts.setVisibility({ threadId, artifactId: head.id, hidden: true });
        expect((yield* Effect.flip(shares.getUrls(created.share))).code).toBe("not_found");
        yield* artifacts.setVisibility({ threadId, artifactId: head.id, hidden: false });
        yield* TestClock.adjust("21 days");
        expect((yield* Effect.flip(shares.getUrls(created.share))).code).toBe("not_found");
      }),
    ),
  );

  it.effect("pauses while hidden and stops for good on revoke", () =>
    runWithShares(
      Effect.gen(function* () {
        const shares = yield* ArtifactShareService.ArtifactShareService;
        const artifacts = yield* ArtifactService.ArtifactService;
        const { head } = yield* publish("# v1");
        const { share, token } = yield* shares.create({
          threadId,
          artifactId: head.id,
          version: 1,
        });

        yield* artifacts.setVisibility({ threadId, artifactId: head.id, hidden: true });
        const hidden = yield* Effect.flip(shares.readPublic(token));
        expect(hidden.message).toBe("Artifact share is not available.");
        yield* artifacts.setVisibility({ threadId, artifactId: head.id, hidden: false });
        expect((yield* shares.readPublic(token)).content).toBe("# v1");

        yield* shares.revoke({ shareId: share.shareId });
        expect((yield* Effect.flip(shares.readPublic(token))).code).toBe("not_found");
        expect((yield* shares.list).shares).toEqual([]);
      }),
    ),
  );

  it.effect("refuses expired and tampered tokens", () =>
    runWithShares(
      Effect.gen(function* () {
        const shares = yield* ArtifactShareService.ArtifactShareService;
        const { head } = yield* publish("# v1");
        const first = yield* shares.create({ threadId, artifactId: head.id, version: 1 });
        const [shareId, signature] = first.token.split(".");
        const tampered = `${shareId}.${signature!.startsWith("A") ? "B" : "A"}${signature!.slice(1)}`;
        expect((yield* Effect.flip(shares.readPublic(tampered))).code).toBe("not_found");

        yield* TestClock.adjust("31 days");
        expect((yield* Effect.flip(shares.readPublic(first.token))).code).toBe("not_found");
        const renewed = yield* shares.create({ threadId, artifactId: head.id, version: 1 });
        expect(renewed.token).not.toBe(first.token);
        expect((yield* Effect.flip(shares.readPublic(first.token))).code).toBe("not_found");
      }),
    ),
  );

  it.effect("imports a shared source as a new locally compiled artifact", () =>
    runWithShares(
      Effect.gen(function* () {
        const shares = yield* ArtifactShareService.ArtifactShareService;
        const artifacts = yield* ArtifactService.ArtifactService;
        yield* insertThread(otherThreadId);
        const source = {
          schemaVersion: 1 as const,
          title: "Chart",
          kind: "html" as const,
          content: "<h1>hi</h1>",
        };
        const first = yield* shares.importIntoThread({ threadId: otherThreadId, source });
        const second = yield* shares.importIntoThread({ threadId: otherThreadId, source });
        expect(first.head.latest.version).toBe(1);
        expect(second.head.id).not.toBe(first.head.id);
        const document = yield* artifacts.readDocument({
          threadId: otherThreadId,
          artifactId: first.head.id,
        });
        expect(document.shellHtml).toContain("<h1>hi</h1>");
      }),
    ),
  );
});
