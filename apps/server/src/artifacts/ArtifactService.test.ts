import * as NodeOS from "node:os";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ArtifactId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ArtifactService from "./ArtifactService.ts";

const makeTestLayer = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-artifacts-test-" });
  const configLayer = ServerConfig.layerTest(NodeOS.tmpdir(), tempDir).pipe(
    Layer.provide(NodeServices.layer),
  );
  const sqlLayer = Sqlite.layerMemory.pipe(
    Layer.provide(NodeServices.layer),
    Layer.provide(configLayer),
  );
  return ArtifactService.layer.pipe(
    Layer.provideMerge(sqlLayer),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(configLayer),
  );
});

describe("ArtifactService", () => {
  it.effect(
    "publishes versions, applies edits, detects baseVersion conflicts, diffs, restores, and toggles visibility",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const layer = yield* makeTestLayer;
          yield* Effect.gen(function* () {
            const artifacts = yield* ArtifactService.ArtifactService;
            const threadId = ThreadId.make("thread-art-1");

            const v1 = yield* artifacts.publish({
              threadId,
              kind: "react",
              title: "Sales Dashboard",
              content: `import React from "react";\nexport default function App() { return <div className="bg-indigo-600 p-4">Hello</div>; }`,
              allowLocalPath: false,
            });
            expect(v1.status).toBe("created");
            expect(v1.head.id).toBe(ArtifactId.make("sales-dashboard"));
            expect(v1.head.latest.version).toBe(1);
            expect(v1.head.latest.vendorLibs).toEqual(["react"]);

            // Targeted edit v1 -> v2
            const v2 = yield* artifacts.publish({
              threadId,
              id: v1.head.id,
              kind: "react",
              title: "Sales Dashboard",
              edits: [{ oldText: "bg-indigo-600", newText: "bg-emerald-600" }],
              baseVersion: 1,
              note: "Switch to emerald",
              allowLocalPath: false,
            });
            expect(v2.status).toBe("updated");
            expect(v2.head.latest.version).toBe(2);

            // Stale baseVersion conflict
            const conflict = yield* Effect.flip(
              artifacts.publish({
                threadId,
                id: v1.head.id,
                kind: "react",
                title: "Sales Dashboard",
                content: `import React from "react"; export default function App() { return <div />; }`,
                baseVersion: 1,
                allowLocalPath: false,
              }),
            );
            expect(conflict.code).toBe("version_conflict");
            expect(conflict.currentVersion).toBe(2);

            // Clean source + compiled shell + diff
            const sourceV2 = yield* artifacts.readSource({ threadId, artifactId: v1.head.id });
            expect(sourceV2.content).toContain("bg-emerald-600");
            expect(sourceV2.content).not.toContain("Content-Security-Policy");

            const docV2 = yield* artifacts.readDocument({ threadId, artifactId: v1.head.id });
            expect(docV2.shellHtml).toContain("<!--T3_ARTIFACT_VENDOR:react-->");
            expect(docV2.vendorAssets[0]?.lib).toBe("react");

            const patch = yield* artifacts.diff({
              threadId,
              artifactId: v1.head.id,
              fromVersion: 1,
              toVersion: 2,
            });
            expect(patch.additions).toBeGreaterThan(0);
            expect(patch.unifiedDiff).toContain("bg-emerald-600");

            // Guest standalone HTML enforces latest-only & unhidden
            const guestOk = yield* artifacts.readStandaloneHtml({
              threadId,
              artifactId: v1.head.id,
              requireCurrentUnhiddenHead: true,
            });
            expect(guestOk.html).toContain("window.__T3_MODS__");

            const guestOld = yield* Effect.flip(
              artifacts.readStandaloneHtml({
                threadId,
                artifactId: v1.head.id,
                version: 1,
                requireCurrentUnhiddenHead: true,
              }),
            );
            expect(guestOld.code).toBe("not_found");

            // 1-click UI Restore v1 as v3
            const restored = yield* artifacts.restore({
              threadId,
              artifactId: v1.head.id,
              version: 1,
            });
            expect(restored.head.latest.version).toBe(3);
            expect(restored.head.latest.restoredFromVersion).toBe(1);

            // Hide hides from default list and blocks guest access; Unhide restores visibility
            yield* artifacts.setVisibility({ threadId, artifactId: v1.head.id, hidden: true });
            const defaultList = yield* artifacts.list({ threadId });
            expect(defaultList.artifacts).toHaveLength(0);
            const hiddenGuest = yield* Effect.flip(
              artifacts.readStandaloneHtml({
                threadId,
                artifactId: v1.head.id,
                requireCurrentUnhiddenHead: true,
              }),
            );
            expect(hiddenGuest.code).toBe("not_found");

            yield* artifacts.setVisibility({ threadId, artifactId: v1.head.id, hidden: false });
            const unhiddenList = yield* artifacts.list({ threadId });
            expect(unhiddenList.artifacts).toHaveLength(1);
          }).pipe(Effect.provide(layer));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("isolates forked child artifacts when the parent thread later rewinds", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const layer = yield* makeTestLayer;
        yield* Effect.gen(function* () {
          const artifacts = yield* ArtifactService.ArtifactService;
          const sql = yield* SqlClient.SqlClient;
          const parentId = ThreadId.make("thread-parent");
          const childId = ThreadId.make("thread-child");
          const run1 = RunId.make("run-1");
          const run2 = RunId.make("run-2");

          // Insert minimal run rows so rewind filtering can observe run ordinals & status
          yield* sql`
            INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
            VALUES
              (${run1}, ${parentId}, 1, 'claudeAgent', 'completed', '2026-12-30T00:00:00.000Z', '{}'),
              (${run2}, ${parentId}, 2, 'claudeAgent', 'completed', '2026-12-30T00:01:00.000Z', '{}')
          `;

          const v1 = yield* artifacts.publish({
            threadId: parentId,
            kind: "markdown",
            title: "Spec",
            content: "# v1",
            runId: run1,
            allowLocalPath: false,
          });
          yield* artifacts.publish({
            threadId: parentId,
            id: v1.head.id,
            kind: "markdown",
            title: "Spec",
            content: "# v2",
            runId: run2,
            allowLocalPath: false,
          });

          // Fork child at run 2
          yield* artifacts.copyForFork({
            sourceThreadId: parentId,
            targetThreadId: childId,
            throughRunOrdinal: 2,
          });

          // Parent rewinds run 2
          yield* sql`
            UPDATE orchestration_v2_projection_runs
            SET status = 'rolled_back'
            WHERE thread_id = ${parentId} AND run_id = ${run2}
          `;

          const parentList = yield* artifacts.list({ threadId: parentId });
          expect(parentList.artifacts[0]?.latest.version).toBe(1);

          // Child still sees v2 unaffected by parent's later rewind
          const childList = yield* artifacts.list({ threadId: childId });
          expect(childList.artifacts[0]?.latest.version).toBe(2);
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );
});
