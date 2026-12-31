import {
  ArtifactError,
  ArtifactHead,
  ArtifactKind,
  ArtifactVendorLib,
  ArtifactVersion,
  type ArtifactEdit,
  type EnvironmentArtifactHead,
  type EnvironmentArtifactsListInput,
  type EnvironmentArtifactsListResult,
  type ThreadArtifactDiffInput,
  type ThreadArtifactDiffResult,
  type ThreadArtifactDocumentInput,
  type ThreadArtifactDocumentResult,
  type ThreadArtifactRestoreInput,
  type ThreadArtifactRestoreResult,
  type ThreadArtifactSetVisibilityInput,
  type ThreadArtifactSetVisibilityResult,
  type ThreadArtifactSourceInput,
  type ThreadArtifactSourceResult,
  type ThreadArtifactsListInput,
  type ThreadArtifactsListResult,
  type ThreadArtifactVersionsInput,
  type ThreadArtifactVersionsResult,
} from "@t3tools/contracts/artifact";
import {
  ArtifactId,
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  TurnItemId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import {
  assembleArtifactHtml,
  artifactSourceFileExtension,
  isValidArtifactId,
  normalizeArtifactSlug,
} from "@t3tools/shared/artifact";
import { createTwoFilesPatch } from "diff";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { resolveAttachmentRelativePath } from "../attachmentPaths.ts";
import { createAttachmentId, removeAttachmentFiles } from "../attachmentStore.ts";
import { makeIsServerInternalPath } from "../auth/serverInternalPaths.ts";
import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import {
  applyArtifactEdits,
  ARTIFACT_MAX_SOURCE_BYTES,
  compileArtifactSource,
} from "./ArtifactCompiler.ts";
import { getArtifactVendorAssetRefs, getArtifactVendorCodeMap } from "./ArtifactRuntimeAssets.ts";

const DEFAULT_VERSIONS_LIMIT = 50;
const DEFAULT_SOURCE_READ_LIMIT = 128_000;

export interface PublishArtifactInput {
  readonly threadId: ThreadId;
  readonly id?: string | undefined;
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly language?: string | undefined;
  readonly note?: string | undefined;
  readonly content?: string | undefined;
  readonly path?: string | undefined;
  readonly edits?: ReadonlyArray<ArtifactEdit> | undefined;
  readonly baseVersion?: number | undefined;
  readonly runId?: RunId | null | undefined;
  readonly allowLocalPath: boolean;
}

export interface PublishArtifactResult {
  readonly head: ArtifactHead;
  readonly status: "created" | "updated";
}

export class ArtifactService extends Context.Service<
  ArtifactService,
  {
    readonly list: (
      input: ThreadArtifactsListInput,
    ) => Effect.Effect<ThreadArtifactsListResult, ArtifactError>;
    readonly subscribeList: (
      input: ThreadArtifactsListInput,
    ) => Stream.Stream<ThreadArtifactsListResult, ArtifactError>;
    readonly listEnvironment: (
      input: EnvironmentArtifactsListInput,
    ) => Effect.Effect<EnvironmentArtifactsListResult, ArtifactError>;
    readonly subscribeEnvironmentList: (
      input: EnvironmentArtifactsListInput,
    ) => Stream.Stream<EnvironmentArtifactsListResult, ArtifactError>;
    readonly versions: (
      input: ThreadArtifactVersionsInput,
    ) => Effect.Effect<ThreadArtifactVersionsResult, ArtifactError>;
    readonly readSource: (
      input: ThreadArtifactSourceInput,
    ) => Effect.Effect<ThreadArtifactSourceResult, ArtifactError>;
    readonly readDocument: (
      input: ThreadArtifactDocumentInput,
    ) => Effect.Effect<ThreadArtifactDocumentResult, ArtifactError>;
    readonly readStandaloneHtml: (input: {
      readonly threadId: ThreadId;
      readonly artifactId: ArtifactId;
      readonly version?: number | undefined;
      readonly requireCurrentUnhiddenHead?: boolean | undefined;
    }) => Effect.Effect<{ readonly title: string; readonly html: string }, ArtifactError>;
    readonly diff: (
      input: ThreadArtifactDiffInput,
    ) => Effect.Effect<ThreadArtifactDiffResult, ArtifactError>;
    readonly publish: (
      input: PublishArtifactInput,
    ) => Effect.Effect<PublishArtifactResult, ArtifactError>;
    readonly restore: (
      input: ThreadArtifactRestoreInput,
    ) => Effect.Effect<ThreadArtifactRestoreResult, ArtifactError>;
    readonly setVisibility: (
      input: ThreadArtifactSetVisibilityInput,
    ) => Effect.Effect<ThreadArtifactSetVisibilityResult, ArtifactError>;
    readonly copyForFork: (input: {
      readonly sourceThreadId: ThreadId;
      readonly targetThreadId: ThreadId;
      readonly throughRunOrdinal: number | null;
    }) => Effect.Effect<void, ArtifactError>;
    readonly notifyThreadChanged: (threadId: ThreadId) => Effect.Effect<void>;
  }
>()("t3/artifacts/ArtifactService") {}

interface RawVersionRow {
  readonly thread_id: string;
  readonly artifact_id: string;
  readonly version: number;
  readonly kind: string;
  readonly title: string;
  readonly language: string | null;
  readonly note: string | null;
  readonly source_attachment_id: string;
  readonly document_attachment_id: string | null;
  readonly vendor_libs_json: string;
  readonly size_bytes: number;
  readonly source_thread_id: string;
  readonly run_id: string | null;
  readonly anchor_run_id: string | null;
  readonly restored_from_version: number | null;
  readonly created_at: string;
  readonly created_seq: number;
}

const VendorLibsJsonSchema = Schema.fromJsonString(Schema.Array(ArtifactVendorLib));
const decodeVendorLibs = Schema.decodeUnknownSync(VendorLibsJsonSchema);
const encodeVendorLibs = Schema.encodeSync(VendorLibsJsonSchema);
const decodeKind = Schema.decodeUnknownSync(ArtifactKind);

function rowToArtifactVersion(row: RawVersionRow): ArtifactVersion {
  let vendorLibs: ReadonlyArray<ArtifactVendorLib> = [];
  try {
    vendorLibs = decodeVendorLibs(row.vendor_libs_json);
  } catch {
    vendorLibs = [];
  }
  return {
    artifactId: ArtifactId.make(row.artifact_id),
    version: row.version,
    kind: decodeKind(row.kind),
    title: row.title,
    ...(row.language !== null ? { language: row.language } : {}),
    ...(row.note !== null ? { note: row.note } : {}),
    sourceAttachmentId: row.source_attachment_id,
    ...(row.document_attachment_id !== null
      ? { documentAttachmentId: row.document_attachment_id }
      : {}),
    vendorLibs,
    sizeBytes: row.size_bytes,
    sourceThreadId: row.source_thread_id as ThreadId,
    runId: row.run_id as RunId | null,
    anchorRunId: row.anchor_run_id as RunId | null,
    ...(row.restored_from_version !== null
      ? { restoredFromVersion: row.restored_from_version }
      : {}),
    createdAt: row.created_at,
  };
}

function storageError(detail: string, cause?: unknown): ArtifactError {
  return new ArtifactError({ code: "storage_error", detail, ...(cause ? { cause } : {}) });
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const isServerInternalPath = yield* makeIsServerInternalPath;
  const maybeEventSink = yield* Effect.serviceOption(EventSink.EventSinkV2);
  const maybeIds = yield* Effect.serviceOption(IdAllocator.IdAllocatorV2);
  const changes = yield* PubSub.unbounded<ThreadId>();

  const emitArtifactTurnItem = Effect.fn("ArtifactService.emitArtifactTurnItem")(function* (input: {
    readonly threadId: ThreadId;
    readonly artifactId: ArtifactId;
    readonly version: number;
    readonly kind: ArtifactKind;
    readonly title: string;
    readonly language?: string | undefined;
    readonly note?: string | undefined;
    readonly restoredFromVersion?: number | undefined;
    readonly sizeBytes: number;
    readonly runId: RunId | null;
    readonly anchorRunId: RunId | null;
    readonly occurredAt: DateTime.Utc;
  }) {
    if (Option.isNone(maybeEventSink) || Option.isNone(maybeIds)) return;
    const eventSink = maybeEventSink.value;
    const ids = maybeIds.value;
    const threadRows = yield* sql<{ readonly provider_instance_id: string | null }>`
      SELECT provider_instance_id
      FROM orchestration_v2_projection_threads
      WHERE thread_id = ${input.threadId}
      LIMIT 1
    `;
    const providerInstanceIdRaw = threadRows[0]?.provider_instance_id;
    if (!providerInstanceIdRaw) return;
    const effectiveRunId = input.runId ?? input.anchorRunId;
    const nodeRow =
      effectiveRunId !== null
        ? (yield* sql<{
            readonly node_id: string;
            readonly provider_thread_id: string | null;
            readonly provider_turn_id: string | null;
          }>`
            SELECT node_id, provider_thread_id, provider_turn_id
            FROM orchestration_v2_projection_nodes
            WHERE thread_id = ${input.threadId}
              AND run_id = ${effectiveRunId}
              AND parent_node_id IS NULL
            LIMIT 1
          `)[0]
        : undefined;
    const ordinalRow = (yield* sql<{ readonly next_ordinal: number }>`
      SELECT COALESCE(MAX(ordinal), 0) + 1 AS next_ordinal
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${input.threadId}
    `)[0];
    const eventId = yield* ids.allocate.event({ threadId: input.threadId });
    const turnItemId = TurnItemId.make(
      `turn-item:artifact:${input.threadId}:${input.artifactId}:v${input.version}`,
    );
    const providerInstanceId = ProviderInstanceId.make(providerInstanceIdRaw);
    const nodeId = nodeRow ? NodeId.make(nodeRow.node_id) : null;
    const providerThreadId = nodeRow?.provider_thread_id
      ? ProviderThreadId.make(nodeRow.provider_thread_id)
      : null;
    const providerTurnId = nodeRow?.provider_turn_id
      ? ProviderTurnId.make(nodeRow.provider_turn_id)
      : null;
    yield* eventSink.write({
      events: [
        {
          id: eventId,
          type: "turn-item.updated",
          threadId: input.threadId,
          ...(effectiveRunId !== null ? { runId: effectiveRunId } : {}),
          ...(nodeId !== null ? { nodeId } : {}),
          providerInstanceId,
          occurredAt: input.occurredAt,
          payload: {
            id: turnItemId,
            threadId: input.threadId,
            runId: effectiveRunId,
            nodeId,
            providerThreadId,
            providerTurnId,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: ordinalRow?.next_ordinal ?? 1,
            status: "completed",
            startedAt: input.occurredAt,
            completedAt: input.occurredAt,
            updatedAt: input.occurredAt,
            type: "artifact",
            title: input.title,
            artifactId: input.artifactId,
            version: input.version,
            kind: input.kind,
            artifactTitle: input.title,
            ...(input.language !== undefined ? { language: input.language } : {}),
            ...(input.note !== undefined ? { note: input.note } : {}),
            ...(input.restoredFromVersion !== undefined
              ? { restoredFromVersion: input.restoredFromVersion }
              : {}),
            sizeBytes: input.sizeBytes,
          },
        },
      ],
    });
  });

  const notifyThreadChanged = Effect.fn("ArtifactService.notifyThreadChanged")(function* (
    threadId: ThreadId,
  ) {
    yield* PubSub.publish(changes, threadId);
  });

  const latestVisibleRunId = Effect.fn("ArtifactService.latestVisibleRunId")(function* (
    threadId: ThreadId,
  ) {
    const rows = yield* sql<{ run_id: string }>`
      SELECT run_id
      FROM orchestration_v2_projection_runs
      WHERE thread_id = ${threadId}
        AND status <> 'rolled_back'
      ORDER BY ordinal DESC
      LIMIT 1
    `.pipe(Effect.mapError((cause) => storageError("Failed to query latest thread run.", cause)));
    return (rows[0]?.run_id as RunId | undefined) ?? null;
  });

  // Only versions whose anchor_run_id is null or points to a non-rolled-back run stay visible.
  const loadVisibleVersionsForThread = Effect.fn("ArtifactService.loadVisibleVersionsForThread")(
    function* (threadId: ThreadId) {
      const rows = yield* sql<RawVersionRow>`
        SELECT v.*
        FROM orchestration_v2_projection_artifact_versions AS v
        LEFT JOIN orchestration_v2_projection_runs AS r
          ON r.thread_id = v.thread_id AND r.run_id = v.anchor_run_id
        WHERE v.thread_id = ${threadId}
          AND (v.anchor_run_id IS NULL OR r.run_id IS NULL OR r.status <> 'rolled_back')
        ORDER BY v.artifact_id ASC, v.version ASC
      `.pipe(Effect.mapError((cause) => storageError("Failed to query thread artifacts.", cause)));
      return rows.map(rowToArtifactVersion);
    },
  );

  const loadVisibilityMap = Effect.fn("ArtifactService.loadVisibilityMap")(function* (
    threadId: ThreadId,
  ) {
    const rows = yield* sql<{ artifact_id: string; hidden_at: string | null }>`
      SELECT artifact_id, hidden_at
      FROM orchestration_v2_projection_artifact_visibility
      WHERE thread_id = ${threadId}
    `.pipe(Effect.mapError((cause) => storageError("Failed to query artifact visibility.", cause)));
    const map = new Map<string, string | null>();
    for (const row of rows) {
      map.set(row.artifact_id, row.hidden_at);
    }
    return map;
  });

  const buildHeads = Effect.fn("ArtifactService.buildHeads")(function* (
    threadId: ThreadId,
    includeHidden: boolean,
  ) {
    const [versions, visibilityMap] = yield* Effect.all([
      loadVisibleVersionsForThread(threadId),
      loadVisibilityMap(threadId),
    ]);
    const grouped = new Map<string, Array<ArtifactVersion>>();
    for (const version of versions) {
      const list = grouped.get(version.artifactId) ?? [];
      list.push(version);
      grouped.set(version.artifactId, list);
    }
    const heads: Array<ArtifactHead> = [];
    for (const [artifactId, list] of grouped) {
      const latest = list[list.length - 1];
      if (!latest) continue;
      const hiddenAt = visibilityMap.get(artifactId) ?? null;
      if (!includeHidden && hiddenAt !== null) continue;
      heads.push({
        id: ArtifactId.make(artifactId),
        threadId,
        latest,
        versionCount: list.length,
        hiddenAt,
      });
    }
    heads.sort((left, right) => right.latest.createdAt.localeCompare(left.latest.createdAt));
    return heads;
  });

  const list = Effect.fn("ArtifactService.list")(function* (input: ThreadArtifactsListInput) {
    const artifacts = yield* buildHeads(input.threadId, input.includeHidden === true);
    return { threadId: input.threadId, artifacts } satisfies ThreadArtifactsListResult;
  });

  const subscribeList = (input: ThreadArtifactsListInput) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        const initial = yield* list(input);
        const updates = Stream.fromSubscription(subscription).pipe(
          Stream.filter((changedThreadId) => changedThreadId === input.threadId),
          Stream.mapEffect(() => list(input)),
        );
        return Stream.concat(Stream.make(initial), updates);
      }),
    );

  const listEnvironment = Effect.fn("ArtifactService.listEnvironment")(function* (
    input: EnvironmentArtifactsListInput,
  ) {
    const includeHidden = input.includeHidden === true;
    const limit = input.limit ?? 100;
    const [versionRows, visibilityRows] = yield* Effect.all([
      sql<RawVersionRow & { readonly thread_title: string }>`
        SELECT v.*, COALESCE(t.title, '') AS thread_title
        FROM orchestration_v2_projection_artifact_versions AS v
        INNER JOIN orchestration_v2_projection_threads AS t
          ON t.thread_id = v.thread_id AND t.deleted_at IS NULL
        LEFT JOIN orchestration_v2_projection_runs AS r
          ON r.thread_id = v.thread_id AND r.run_id = v.anchor_run_id
        WHERE v.anchor_run_id IS NULL OR r.run_id IS NULL OR r.status <> 'rolled_back'
        ORDER BY v.thread_id ASC, v.artifact_id ASC, v.version ASC
      `.pipe(
        Effect.mapError((cause) => storageError("Failed to query environment artifacts.", cause)),
      ),
      sql<{
        readonly thread_id: string;
        readonly artifact_id: string;
        readonly hidden_at: string | null;
      }>`
        SELECT thread_id, artifact_id, hidden_at
        FROM orchestration_v2_projection_artifact_visibility
      `.pipe(
        Effect.mapError((cause) =>
          storageError("Failed to query environment artifact visibility.", cause),
        ),
      ),
    ]);

    const visibilityByKey = new Map<string, string | null>();
    for (const row of visibilityRows) {
      visibilityByKey.set(`${row.thread_id}\0${row.artifact_id}`, row.hidden_at);
    }

    const grouped = new Map<
      string,
      {
        readonly threadId: ThreadId;
        readonly threadTitle: string;
        readonly artifactId: ArtifactId;
        readonly versions: Array<ArtifactVersion>;
      }
    >();
    for (const row of versionRows) {
      const key = `${row.thread_id}\0${row.artifact_id}`;
      const existing = grouped.get(key);
      const parsed = rowToArtifactVersion(row);
      if (existing) {
        existing.versions.push(parsed);
      } else {
        grouped.set(key, {
          threadId: row.thread_id as ThreadId,
          threadTitle: row.thread_title,
          artifactId: ArtifactId.make(row.artifact_id),
          versions: [parsed],
        });
      }
    }

    const artifacts: Array<EnvironmentArtifactHead> = [];
    for (const [key, entry] of grouped) {
      const latest = entry.versions[entry.versions.length - 1];
      if (!latest) continue;
      const hiddenAt = visibilityByKey.get(key) ?? null;
      if (!includeHidden && hiddenAt !== null) continue;
      artifacts.push({
        id: entry.artifactId,
        threadId: entry.threadId,
        threadTitle: entry.threadTitle,
        latest,
        versionCount: entry.versions.length,
        hiddenAt,
      });
    }
    artifacts.sort((left, right) => right.latest.createdAt.localeCompare(left.latest.createdAt));
    return {
      artifacts: artifacts.slice(0, limit),
    } satisfies EnvironmentArtifactsListResult;
  });

  const subscribeEnvironmentList = (input: EnvironmentArtifactsListInput) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        const initial = yield* listEnvironment(input);
        const updates = Stream.fromSubscription(subscription).pipe(
          Stream.mapEffect(() => listEnvironment(input)),
        );
        return Stream.concat(Stream.make(initial), updates);
      }),
    );

  const loadVisibleVersionsForArtifact = Effect.fn(
    "ArtifactService.loadVisibleVersionsForArtifact",
  )(function* (threadId: ThreadId, artifactId: ArtifactId) {
    const rows = yield* sql<RawVersionRow>`
        SELECT v.*
        FROM orchestration_v2_projection_artifact_versions AS v
        LEFT JOIN orchestration_v2_projection_runs AS r
          ON r.thread_id = v.thread_id AND r.run_id = v.anchor_run_id
        WHERE v.thread_id = ${threadId}
          AND v.artifact_id = ${artifactId}
          AND (v.anchor_run_id IS NULL OR r.run_id IS NULL OR r.status <> 'rolled_back')
        ORDER BY v.version DESC
      `.pipe(Effect.mapError((cause) => storageError("Failed to query artifact versions.", cause)));
    return rows.map(rowToArtifactVersion);
  });

  const versions = Effect.fn("ArtifactService.versions")(function* (
    input: ThreadArtifactVersionsInput,
  ) {
    const all = yield* loadVisibleVersionsForArtifact(input.threadId, input.artifactId);
    const filtered =
      input.beforeVersion === undefined
        ? all
        : all.filter((entry) => entry.version < input.beforeVersion!);
    const limit = input.limit ?? DEFAULT_VERSIONS_LIMIT;
    const page = filtered.slice(0, limit);
    return {
      threadId: input.threadId,
      artifactId: input.artifactId,
      versions: page,
      hasMore: filtered.length > limit,
    } satisfies ThreadArtifactVersionsResult;
  });

  const resolveAttachmentText = Effect.fn("ArtifactService.resolveAttachmentText")(function* (
    attachmentId: string,
  ) {
    const filePath = resolveAttachmentRelativePath({
      attachmentsDir: config.attachmentsDir,
      relativePath: attachmentId,
    });
    if (filePath === null) {
      return yield* storageError(`Invalid artifact attachment path: ${attachmentId}`);
    }
    return yield* fs
      .readFileString(filePath)
      .pipe(Effect.mapError((cause) => storageError(`Failed to read artifact file.`, cause)));
  });

  const resolveTargetVersion = Effect.fn("ArtifactService.resolveTargetVersion")(function* (
    threadId: ThreadId,
    artifactId: ArtifactId,
    version?: number,
  ) {
    const list = yield* loadVisibleVersionsForArtifact(threadId, artifactId);
    const target =
      version === undefined ? list[0] : list.find((entry) => entry.version === version);
    if (target === undefined) {
      return yield* new ArtifactError({
        code: "not_found",
        detail:
          version === undefined
            ? `Artifact "${artifactId}" was not found in this thread.`
            : `Artifact "${artifactId}" version ${version} was not found in this thread.`,
      });
    }
    return { target, latest: list[0]!, versionCount: list.length };
  });

  const readSource = Effect.fn("ArtifactService.readSource")(function* (
    input: ThreadArtifactSourceInput,
  ) {
    const { target } = yield* resolveTargetVersion(input.threadId, input.artifactId, input.version);
    const raw = yield* resolveAttachmentText(target.sourceAttachmentId);
    const buf = Buffer.from(raw, "utf8");
    const offset = Math.min(input.offset ?? 0, buf.length);
    const limit = input.limit ?? DEFAULT_SOURCE_READ_LIMIT;
    const end = Math.min(offset + limit, buf.length);
    const content = buf.subarray(offset, end).toString("utf8");
    return {
      threadId: input.threadId,
      artifactId: input.artifactId,
      version: target.version,
      kind: target.kind,
      title: target.title,
      ...(target.language !== undefined ? { language: target.language } : {}),
      content,
      totalBytes: buf.length,
      offset,
      truncated: end < buf.length,
    } satisfies ThreadArtifactSourceResult;
  });

  const readDocument = Effect.fn("ArtifactService.readDocument")(function* (
    input: ThreadArtifactDocumentInput,
  ) {
    const { target } = yield* resolveTargetVersion(input.threadId, input.artifactId, input.version);
    if (target.documentAttachmentId === undefined) {
      return yield* new ArtifactError({
        code: "invalid_request",
        detail: `Artifact "${input.artifactId}" (${target.kind}) renders from source rather than a compiled HTML document.`,
      });
    }
    const [shellHtml, vendorAssets] = yield* Effect.all([
      resolveAttachmentText(target.documentAttachmentId),
      getArtifactVendorAssetRefs(target.vendorLibs),
    ]);
    return {
      threadId: input.threadId,
      artifactId: input.artifactId,
      version: target.version,
      kind: target.kind,
      title: target.title,
      shellHtml,
      vendorAssets,
    } satisfies ThreadArtifactDocumentResult;
  });

  const readStandaloneHtml = Effect.fn("ArtifactService.readStandaloneHtml")(function* (input: {
    readonly threadId: ThreadId;
    readonly artifactId: ArtifactId;
    readonly version?: number | undefined;
    readonly requireCurrentUnhiddenHead?: boolean | undefined;
  }) {
    const { target, latest } = yield* resolveTargetVersion(
      input.threadId,
      input.artifactId,
      input.version,
    );
    if (input.requireCurrentUnhiddenHead) {
      const visibility = yield* loadVisibilityMap(input.threadId);
      if (
        visibility.get(input.artifactId) !== null &&
        visibility.get(input.artifactId) !== undefined
      ) {
        return yield* new ArtifactError({
          code: "not_found",
          detail: "This artifact is hidden.",
        });
      }
      if (target.version !== latest.version) {
        return yield* new ArtifactError({
          code: "not_found",
          detail: "Only the latest version is accessible on a guest share.",
        });
      }
    }
    if (target.documentAttachmentId === undefined) {
      const sourceText = yield* resolveAttachmentText(target.sourceAttachmentId);
      const escaped = sourceText.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const escapedTitle = target.title
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
      return {
        title: target.title,
        html: `<!doctype html><html><head><meta charset="utf-8"/><title>${escapedTitle}</title><style>:root{color-scheme:light dark}body{margin:0;padding:20px;font:13px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre-wrap;word-break:break-word;background:Canvas;color:CanvasText}</style></head><body><pre style="margin:0;font:inherit;white-space:pre-wrap">${escaped}</pre></body></html>`,
      };
    }
    const [shellHtml, codeMap] = yield* Effect.all([
      resolveAttachmentText(target.documentAttachmentId),
      getArtifactVendorCodeMap(target.vendorLibs),
    ]);
    return {
      title: target.title,
      html: assembleArtifactHtml(shellHtml, codeMap),
    };
  });

  const diff = Effect.fn("ArtifactService.diff")(function* (input: ThreadArtifactDiffInput) {
    const [fromDoc, toDoc] = yield* Effect.all([
      resolveTargetVersion(input.threadId, input.artifactId, input.fromVersion),
      resolveTargetVersion(input.threadId, input.artifactId, input.toVersion),
    ]);
    const [fromText, toText] = yield* Effect.all([
      resolveAttachmentText(fromDoc.target.sourceAttachmentId),
      resolveAttachmentText(toDoc.target.sourceAttachmentId),
    ]);
    const unifiedDiff = createTwoFilesPatch(
      `${input.artifactId}@v${input.fromVersion}`,
      `${input.artifactId}@v${input.toVersion}`,
      fromText,
      toText,
      "",
      "",
      { context: 3 },
    );
    let additions = 0;
    let deletions = 0;
    for (const line of unifiedDiff.split("\n")) {
      if (line.startsWith("+") && !line.startsWith("+++")) additions++;
      else if (line.startsWith("-") && !line.startsWith("---")) deletions++;
    }
    return {
      threadId: input.threadId,
      artifactId: input.artifactId,
      fromVersion: input.fromVersion,
      toVersion: input.toVersion,
      unifiedDiff,
      additions,
      deletions,
    } satisfies ThreadArtifactDiffResult;
  });

  const nextCreatedSeq = Effect.fn("ArtifactService.nextCreatedSeq")(function* (
    threadId: ThreadId,
  ) {
    const rows = yield* sql<{ max_seq: number | null }>`
      SELECT MAX(created_seq) AS max_seq
      FROM orchestration_v2_projection_artifact_versions
      WHERE thread_id = ${threadId}
    `.pipe(Effect.mapError((cause) => storageError("Failed to compute artifact sequence.", cause)));
    return (rows[0]?.max_seq ?? 0) + 1;
  });

  const nextMonotonicVersion = Effect.fn("ArtifactService.nextMonotonicVersion")(function* (
    threadId: ThreadId,
    artifactId: ArtifactId,
  ) {
    const rows = yield* sql<{ max_version: number | null }>`
      SELECT MAX(version) AS max_version
      FROM orchestration_v2_projection_artifact_versions
      WHERE thread_id = ${threadId} AND artifact_id = ${artifactId}
    `.pipe(Effect.mapError((cause) => storageError("Failed to compute artifact version.", cause)));
    return (rows[0]?.max_version ?? 0) + 1;
  });

  const allocateArtifactId = Effect.fn("ArtifactService.allocateArtifactId")(function* (
    threadId: ThreadId,
    requestedId: string | undefined,
    title: string,
  ) {
    if (requestedId !== undefined) {
      const trimmed = requestedId.trim().toLowerCase();
      if (!isValidArtifactId(trimmed)) {
        return yield* new ArtifactError({
          code: "invalid_request",
          detail: `Invalid artifact id "${requestedId}". Use 1-64 lowercase letters, digits, hyphens, or underscores starting with a letter or digit.`,
        });
      }
      return ArtifactId.make(trimmed);
    }
    const existingRows = yield* sql<{ artifact_id: string }>`
      SELECT DISTINCT artifact_id
      FROM orchestration_v2_projection_artifact_versions
      WHERE thread_id = ${threadId}
    `.pipe(
      Effect.mapError((cause) => storageError("Failed to check existing artifact IDs.", cause)),
    );
    const existing = new Set(existingRows.map((row) => row.artifact_id));
    const base = normalizeArtifactSlug(title);
    if (!existing.has(base)) return ArtifactId.make(base);
    for (let suffix = 2; suffix < 10_000; suffix++) {
      const candidate = `${base.slice(0, 58)}-${suffix}`;
      if (!existing.has(candidate)) return ArtifactId.make(candidate);
    }
    const nowMillis = DateTime.toEpochMillis(yield* DateTime.now);
    return ArtifactId.make(`${base.slice(0, 50)}-${nowMillis}`);
  });

  const removeAttachmentBlobs = Effect.fn("ArtifactService.removeAttachmentBlobs")(function* (
    attachmentIds: ReadonlyArray<string>,
  ) {
    yield* Effect.forEach(
      attachmentIds,
      (attachmentId) => {
        const targetPath = resolveAttachmentRelativePath({
          attachmentsDir: config.attachmentsDir,
          relativePath: attachmentId,
        });
        return targetPath === null
          ? Effect.void
          : removeAttachmentFiles(fs, targetPath).pipe(Effect.ignore);
      },
      { discard: true },
    );
  });

  const writeAttachmentBlob = Effect.fn("ArtifactService.writeAttachmentBlob")(function* (
    threadId: ThreadId,
    extension: string,
    content: string,
  ) {
    const attachmentId = createAttachmentId(threadId, extension);
    if (attachmentId === null) {
      return yield* storageError("Could not create artifact attachment ID.");
    }
    const targetPath = resolveAttachmentRelativePath({
      attachmentsDir: config.attachmentsDir,
      relativePath: attachmentId,
    });
    if (targetPath === null) {
      return yield* storageError("Could not resolve artifact attachment path.");
    }
    yield* fs
      .makeDirectory(config.attachmentsDir, { recursive: true })
      .pipe(Effect.mapError((cause) => storageError("Failed to create attachments dir.", cause)));
    yield* fs
      .writeFileString(targetPath, content)
      .pipe(Effect.mapError((cause) => storageError("Failed to write artifact blob.", cause)));
    return attachmentId;
  });

  const publish = Effect.fn("ArtifactService.publish")(function* (input: PublishArtifactInput) {
    const sourceInputCount =
      (input.content !== undefined ? 1 : 0) +
      (input.path !== undefined ? 1 : 0) +
      (input.edits !== undefined && input.edits.length > 0 ? 1 : 0);
    if (sourceInputCount !== 1) {
      return yield* new ArtifactError({
        code: "invalid_request",
        detail: "Pass exactly one of content, path, or edits.",
      });
    }

    const artifactId = yield* allocateArtifactId(input.threadId, input.id, input.title);
    const existingVersions = yield* loadVisibleVersionsForArtifact(input.threadId, artifactId);
    const currentHead = existingVersions[0];

    if (input.baseVersion !== undefined) {
      const currentVersion = currentHead?.version;
      if (currentVersion !== input.baseVersion) {
        return yield* new ArtifactError({
          code: "version_conflict",
          detail:
            currentVersion === undefined
              ? `Expected baseVersion ${input.baseVersion}, but artifact "${artifactId}" does not exist yet.`
              : `Version conflict for "${artifactId}": expected baseVersion ${input.baseVersion}, but current version is ${currentVersion}. Read the latest version with artifact_read first.`,
          ...(currentVersion !== undefined ? { currentVersion } : {}),
        });
      }
    }

    let source: string;
    if (input.path !== undefined) {
      if (!input.allowLocalPath) {
        return yield* new ArtifactError({
          code: "capability_denied",
          detail:
            "Pass content or edits instead of path: only full-access threads may pass a local file path.",
        });
      }
      if (!path.isAbsolute(input.path)) {
        return yield* new ArtifactError({
          code: "invalid_request",
          detail: "Artifact path must be an absolute file path.",
        });
      }
      if (yield* isServerInternalPath(input.path)) {
        return yield* new ArtifactError({
          code: "capability_denied",
          detail: "Cannot read server internal files as artifact source.",
        });
      }
      const stat = yield* fs.stat(input.path).pipe(
        Effect.mapError(
          (cause) =>
            new ArtifactError({
              code: "invalid_request",
              detail: `File not found or unreadable: ${input.path}`,
              cause,
            }),
        ),
      );
      if (Number(stat.size) > ARTIFACT_MAX_SOURCE_BYTES) {
        return yield* new ArtifactError({
          code: "invalid_request",
          detail: `File ${input.path} exceeds the 2.00 MiB artifact source limit.`,
        });
      }
      source = yield* fs.readFileString(input.path).pipe(
        Effect.mapError(
          (cause) =>
            new ArtifactError({
              code: "invalid_request",
              detail: `Failed to read ${input.path}.`,
              cause,
            }),
        ),
      );
    } else if (input.edits !== undefined && input.edits.length > 0) {
      if (currentHead === undefined) {
        return yield* new ArtifactError({
          code: "invalid_request",
          detail: `Cannot apply edits: artifact "${artifactId}" does not exist yet. Pass content or path to create it.`,
        });
      }
      const previousSource = yield* resolveAttachmentText(currentHead.sourceAttachmentId);
      source = yield* applyArtifactEdits(previousSource, input.edits);
    } else {
      source = input.content!;
    }

    const compiled = yield* compileArtifactSource({ kind: input.kind, source });
    const sourceExt = artifactSourceFileExtension(input.kind, input.language);
    const sourceAttachmentId = yield* writeAttachmentBlob(input.threadId, sourceExt, source);
    const documentAttachmentId =
      compiled.shellHtml !== undefined
        ? yield* writeAttachmentBlob(input.threadId, ".html", compiled.shellHtml).pipe(
            Effect.tapError(() => removeAttachmentBlobs([sourceAttachmentId])),
          )
        : undefined;

    const cleanupStaged = removeAttachmentBlobs(
      documentAttachmentId !== undefined
        ? [sourceAttachmentId, documentAttachmentId]
        : [sourceAttachmentId],
    );

    const version = yield* nextMonotonicVersion(input.threadId, artifactId).pipe(
      Effect.tapError(() => cleanupStaged),
    );
    const createdSeq = yield* nextCreatedSeq(input.threadId).pipe(
      Effect.tapError(() => cleanupStaged),
    );
    const now = yield* DateTime.now;
    const createdAt = DateTime.formatIso(now);
    const runId = input.runId ?? null;
    const anchorRunId = runId ?? (yield* latestVisibleRunId(input.threadId));
    const sizeBytes = Buffer.byteLength(source, "utf8");
    const vendorLibsJson = encodeVendorLibs(compiled.vendorLibs);
    const trimmedTitle = input.title.trim().slice(0, 200) || "Artifact";
    const trimmedLanguage = input.language?.trim().slice(0, 48) || null;
    const trimmedNote = input.note?.trim().slice(0, 400) || null;

    yield* sql`
      INSERT INTO orchestration_v2_projection_artifact_versions (
        thread_id, artifact_id, version, kind, title, language, note,
        source_attachment_id, document_attachment_id, vendor_libs_json,
        size_bytes, source_thread_id, run_id, anchor_run_id,
        restored_from_version, created_at, created_seq
      ) VALUES (
        ${input.threadId}, ${artifactId}, ${version}, ${input.kind}, ${trimmedTitle},
        ${trimmedLanguage}, ${trimmedNote}, ${sourceAttachmentId}, ${documentAttachmentId ?? null},
        ${vendorLibsJson}, ${sizeBytes}, ${input.threadId}, ${runId}, ${anchorRunId},
        ${null}, ${createdAt}, ${createdSeq}
      )
    `.pipe(
      Effect.mapError((cause) => storageError("Failed to commit artifact version.", cause)),
      Effect.tapError(() => cleanupStaged),
    );

    const visibility = yield* loadVisibilityMap(input.threadId);
    const hiddenAt = visibility.get(artifactId) ?? null;
    const head: ArtifactHead = {
      id: artifactId,
      threadId: input.threadId,
      latest: {
        artifactId,
        version,
        kind: input.kind,
        title: trimmedTitle,
        ...(trimmedLanguage !== null ? { language: trimmedLanguage } : {}),
        ...(trimmedNote !== null ? { note: trimmedNote } : {}),
        sourceAttachmentId,
        ...(documentAttachmentId !== undefined ? { documentAttachmentId } : {}),
        vendorLibs: compiled.vendorLibs,
        sizeBytes,
        sourceThreadId: input.threadId,
        runId,
        anchorRunId,
        createdAt,
      },
      versionCount: existingVersions.length + 1,
      hiddenAt,
    };

    yield* emitArtifactTurnItem({
      threadId: input.threadId,
      artifactId,
      version,
      kind: input.kind,
      title: trimmedTitle,
      ...(trimmedLanguage !== null ? { language: trimmedLanguage } : {}),
      ...(trimmedNote !== null ? { note: trimmedNote } : {}),
      sizeBytes,
      runId,
      anchorRunId,
      occurredAt: now,
    }).pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("Failed to write artifact timeline item", {
          threadId: input.threadId,
          artifactId,
          cause,
        }),
      ),
      Effect.ignore,
    );
    yield* notifyThreadChanged(input.threadId);
    return {
      head,
      status: currentHead === undefined ? "created" : "updated",
    } satisfies PublishArtifactResult;
  });

  const restore = Effect.fn("ArtifactService.restore")(function* (
    input: ThreadArtifactRestoreInput,
  ) {
    const { target, versionCount } = yield* resolveTargetVersion(
      input.threadId,
      input.artifactId,
      input.version,
    );
    const nextVersion = yield* nextMonotonicVersion(input.threadId, input.artifactId);
    const createdSeq = yield* nextCreatedSeq(input.threadId);
    const anchorRunId = yield* latestVisibleRunId(input.threadId);
    const createdAtNow = yield* DateTime.now;
    const createdAt = DateTime.formatIso(createdAtNow);
    const note = `Restored from v${target.version}`;

    yield* sql`
      INSERT INTO orchestration_v2_projection_artifact_versions (
        thread_id, artifact_id, version, kind, title, language, note,
        source_attachment_id, document_attachment_id, vendor_libs_json,
        size_bytes, source_thread_id, run_id, anchor_run_id,
        restored_from_version, created_at, created_seq
      ) VALUES (
        ${input.threadId}, ${input.artifactId}, ${nextVersion}, ${target.kind}, ${target.title},
        ${target.language ?? null}, ${note}, ${target.sourceAttachmentId},
        ${target.documentAttachmentId ?? null}, ${encodeVendorLibs(target.vendorLibs)},
        ${target.sizeBytes}, ${target.sourceThreadId}, ${null}, ${anchorRunId},
        ${target.version}, ${createdAt}, ${createdSeq}
      )
    `.pipe(Effect.mapError((cause) => storageError("Failed to restore artifact version.", cause)));

    const visibility = yield* loadVisibilityMap(input.threadId);
    const head: ArtifactHead = {
      id: input.artifactId,
      threadId: input.threadId,
      latest: {
        ...target,
        version: nextVersion,
        note,
        runId: null,
        anchorRunId,
        restoredFromVersion: target.version,
        createdAt,
      },
      versionCount: versionCount + 1,
      hiddenAt: visibility.get(input.artifactId) ?? null,
    };

    yield* emitArtifactTurnItem({
      threadId: input.threadId,
      artifactId: input.artifactId,
      version: nextVersion,
      kind: target.kind,
      title: target.title,
      ...(target.language !== undefined ? { language: target.language } : {}),
      note,
      restoredFromVersion: target.version,
      sizeBytes: target.sizeBytes,
      runId: null,
      anchorRunId,
      occurredAt: createdAtNow,
    }).pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("Failed to write restored artifact timeline item", {
          threadId: input.threadId,
          artifactId: input.artifactId,
          cause,
        }),
      ),
      Effect.ignore,
    );
    yield* notifyThreadChanged(input.threadId);
    return { head } satisfies ThreadArtifactRestoreResult;
  });

  const setVisibility = Effect.fn("ArtifactService.setVisibility")(function* (
    input: ThreadArtifactSetVisibilityInput,
  ) {
    const { latest, versionCount } = yield* resolveTargetVersion(input.threadId, input.artifactId);
    const hiddenAt = input.hidden ? DateTime.formatIso(yield* DateTime.now) : null;
    const updatedSeq = yield* nextCreatedSeq(input.threadId);

    yield* sql`
      INSERT INTO orchestration_v2_projection_artifact_visibility (
        thread_id, artifact_id, hidden_at, updated_seq
      ) VALUES (
        ${input.threadId}, ${input.artifactId}, ${hiddenAt}, ${updatedSeq}
      )
      ON CONFLICT(thread_id, artifact_id) DO UPDATE SET
        hidden_at = excluded.hidden_at,
        updated_seq = excluded.updated_seq
    `.pipe(
      Effect.mapError((cause) => storageError("Failed to update artifact visibility.", cause)),
    );

    const head: ArtifactHead = {
      id: input.artifactId,
      threadId: input.threadId,
      latest,
      versionCount,
      hiddenAt,
    };
    yield* notifyThreadChanged(input.threadId);
    return { head } satisfies ThreadArtifactSetVisibilityResult;
  });

  // Snapshots visible versions up to the fork run ordinal so later parent rewinds never affect the child.
  const copyForFork = Effect.fn("ArtifactService.copyForFork")(
    function* (input: {
      readonly sourceThreadId: ThreadId;
      readonly targetThreadId: ThreadId;
      readonly throughRunOrdinal: number | null;
    }) {
      const rows =
        input.throughRunOrdinal === null
          ? yield* sql<RawVersionRow>`
              SELECT v.*
              FROM orchestration_v2_projection_artifact_versions AS v
              LEFT JOIN orchestration_v2_projection_runs AS r
                ON r.thread_id = v.thread_id AND r.run_id = v.anchor_run_id
              WHERE v.thread_id = ${input.sourceThreadId}
                AND (v.anchor_run_id IS NULL OR r.run_id IS NULL OR r.status <> 'rolled_back')
              ORDER BY v.created_seq ASC
            `
          : yield* sql<RawVersionRow>`
              SELECT v.*
              FROM orchestration_v2_projection_artifact_versions AS v
              LEFT JOIN orchestration_v2_projection_runs AS r
                ON r.thread_id = v.thread_id AND r.run_id = v.anchor_run_id
              WHERE v.thread_id = ${input.sourceThreadId}
                AND (
                  v.anchor_run_id IS NULL
                  OR (r.ordinal <= ${input.throughRunOrdinal} AND r.status <> 'rolled_back')
                )
              ORDER BY v.created_seq ASC
            `;

      for (const row of rows) {
        yield* sql`
          INSERT OR IGNORE INTO orchestration_v2_projection_artifact_versions (
            thread_id, artifact_id, version, kind, title, language, note,
            source_attachment_id, document_attachment_id, vendor_libs_json,
            size_bytes, source_thread_id, run_id, anchor_run_id,
            restored_from_version, created_at, created_seq
          ) VALUES (
            ${input.targetThreadId}, ${row.artifact_id}, ${row.version}, ${row.kind}, ${row.title},
            ${row.language}, ${row.note}, ${row.source_attachment_id}, ${row.document_attachment_id},
            ${row.vendor_libs_json}, ${row.size_bytes}, ${row.source_thread_id}, ${row.run_id},
            ${row.anchor_run_id}, ${row.restored_from_version}, ${row.created_at}, ${row.created_seq}
          )
        `;
      }

      const visRows = yield* sql<{
        artifact_id: string;
        hidden_at: string | null;
        updated_seq: number;
      }>`
        SELECT artifact_id, hidden_at, updated_seq
        FROM orchestration_v2_projection_artifact_visibility
        WHERE thread_id = ${input.sourceThreadId}
      `;
      for (const vis of visRows) {
        yield* sql`
          INSERT OR IGNORE INTO orchestration_v2_projection_artifact_visibility (
            thread_id, artifact_id, hidden_at, updated_seq
          ) VALUES (
            ${input.targetThreadId}, ${vis.artifact_id}, ${vis.hidden_at}, ${vis.updated_seq}
          )
        `;
      }
    },
    (effect) =>
      effect.pipe(
        Effect.mapError((cause) =>
          storageError("Failed to copy artifacts for forked thread.", cause),
        ),
      ),
  );

  return ArtifactService.of({
    list,
    subscribeList,
    listEnvironment,
    subscribeEnvironmentList,
    versions,
    readSource,
    readDocument,
    readStandaloneHtml,
    diff,
    publish,
    restore,
    setVisibility,
    copyForFork,
    notifyThreadChanged,
  });
});

export const layer = Layer.effect(ArtifactService, make);
