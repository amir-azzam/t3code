import type { ArtifactError } from "@t3tools/contracts/artifact";
import {
  ARTIFACT_SHARE_PAGE_ROUTE,
  ARTIFACT_SHARE_TTL_MS,
  ArtifactShareError,
  type ArtifactShareCreateInput,
  type ArtifactShareCreateResult,
  type ArtifactShareGetUrlsInput,
  type ArtifactShareRevokeInput,
  type ArtifactSharesListResult,
  type ArtifactShareUrl,
  PUBLIC_ARTIFACT_MAX_CONTENT_BYTES,
  type PublicArtifactReadResult,
  type ThreadArtifactImportInput,
  type ThreadArtifactImportResult,
} from "@t3tools/contracts/artifactShare";
import { ArtifactId, ArtifactShareId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { artifactHasCompiledDocument } from "@t3tools/shared/artifact";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as PayloadSigner from "../auth/PayloadSigner.ts";
import { base64UrlEncode } from "../auth/utils.ts";
import { CloudManagedEndpointRuntime } from "../cloud/ManagedEndpointRuntime.ts";
import * as ServerConfig from "../config.ts";
import * as DirectEndpoints from "../environment/DirectEndpoints.ts";
import { resolveLocalOrigin } from "../startupAccess.ts";
import * as ArtifactService from "./ArtifactService.ts";

const SIGNING_SECRET_NAME = "artifact-share-signing-key";
const SHARE_ID_BYTES = 16;

export class ArtifactShareService extends Context.Service<
  ArtifactShareService,
  {
    readonly create: (
      input: ArtifactShareCreateInput,
    ) => Effect.Effect<ArtifactShareCreateResult, ArtifactShareError>;
    readonly list: Effect.Effect<ArtifactSharesListResult, ArtifactShareError>;
    /** The links of a live share, without republishing it. */
    readonly getUrls: (
      input: ArtifactShareGetUrlsInput,
    ) => Effect.Effect<ArtifactShareCreateResult, ArtifactShareError>;
    readonly revoke: (input: ArtifactShareRevokeInput) => Effect.Effect<void, ArtifactShareError>;
    /** What an anonymous holder of the token gets. Every refusal looks the same. */
    readonly readPublic: (
      token: string,
    ) => Effect.Effect<PublicArtifactReadResult, ArtifactShareError>;
    readonly importIntoThread: (
      input: ThreadArtifactImportInput,
    ) => Effect.Effect<ThreadArtifactImportResult, ArtifactShareError>;
  }
>()("t3/artifacts/ArtifactShareService") {}

interface ShareRow {
  readonly share_id: string;
  readonly thread_id: string;
  readonly artifact_id: string;
  readonly version: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly expires_at: string;
}

const unavailable = (cause?: unknown) =>
  new ArtifactShareError({
    code: "not_found",
    detail: "Artifact share is not available.",
    ...(cause === undefined ? {} : { cause }),
  });

const storageError = (detail: string, cause: unknown) =>
  new ArtifactShareError({ code: "storage_error", detail, cause });

const fromArtifactError = (error: ArtifactError) =>
  new ArtifactShareError({
    code:
      error.code === "not_found" || error.code === "storage_error" ? error.code : "invalid_request",
    detail: error.detail,
    cause: error,
  });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const config = yield* ServerConfig.ServerConfig;
  const managedEndpoint = yield* CloudManagedEndpointRuntime;
  const directEndpoints = yield* DirectEndpoints.DirectEndpoints;
  const artifacts = yield* ArtifactService.ArtifactService;
  const signer = yield* PayloadSigner.make(SIGNING_SECRET_NAME);

  const signatureInput = (shareId: string) => `artifact-share:${shareId}`;

  /** False once the thread is deleted or the owner hides the artifact. */
  const isShareable = Effect.fn("ArtifactShareService.isShareable")(function* (
    threadId: string,
    artifactId: string,
  ) {
    const rows = yield* sql`
      SELECT 1
      FROM orchestration_v2_projection_threads AS t
      LEFT JOIN orchestration_v2_projection_artifact_visibility AS vis
        ON vis.thread_id = t.thread_id AND vis.artifact_id = ${artifactId}
      WHERE t.thread_id = ${threadId}
        AND t.deleted_at IS NULL
        AND vis.hidden_at IS NULL
    `.pipe(Effect.mapError((cause) => storageError("Failed to check the artifact.", cause)));
    return rows.length > 0;
  });

  const shareUrls = Effect.fn("ArtifactShareService.shareUrls")(function* (token: string) {
    const connector = yield* managedEndpoint.inspectConnector;
    const direct = yield* directEndpoints.resolve();
    // Built from this server's own addresses, never from a request's Host header.
    // A tunnel with no ready connection would hand out a link nobody can open.
    const connectReady = (connector?.readyConnections ?? 0) > 0;
    const bases = [
      ...(connectReady && connector?.hostname
        ? [{ reach: "connect" as const, base: `https://${connector.hostname}` }]
        : []),
      ...direct.map((endpoint) => ({ reach: endpoint.kind, base: endpoint.httpBaseUrl })),
      {
        reach: "local" as const,
        base: config.devUrl?.origin ?? resolveLocalOrigin(config.host, config.port),
      },
    ];
    const urls = new Map<string, ArtifactShareUrl>();
    for (const { reach, base } of bases) {
      const url = `${new URL(ARTIFACT_SHARE_PAGE_ROUTE, base).toString()}#${token}`;
      if (!urls.has(url)) urls.set(url, { reach, url });
    }
    return [...urls.values()];
  });

  /** The share record plus its signed token and links. */
  const shareResult = Effect.fn("ArtifactShareService.shareResult")(function* (
    row: ShareRow,
    source: Pick<ArtifactShareCreateResult["share"], "title" | "kind">,
  ) {
    const shareId = ArtifactShareId.make(row.share_id);
    const signature = yield* signer
      .sign(signatureInput(shareId))
      .pipe(Effect.mapError((cause) => storageError("Failed to sign the artifact share.", cause)));
    const token = `${shareId}.${signature}`;
    return {
      share: {
        shareId,
        threadId: ThreadId.make(row.thread_id),
        artifactId: ArtifactId.make(row.artifact_id),
        version: row.version,
        title: source.title,
        kind: source.kind,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        expiresAt: row.expires_at,
      },
      token,
      urls: yield* shareUrls(token),
    } satisfies ArtifactShareCreateResult;
  });

  const create = Effect.fn("ArtifactShareService.create")(function* (
    input: ArtifactShareCreateInput,
  ) {
    const source = yield* artifacts
      .readSource({ ...input, limit: 1 })
      .pipe(Effect.mapError(fromArtifactError));
    if (!(yield* isShareable(input.threadId, input.artifactId))) {
      return yield* new ArtifactShareError({
        code: "invalid_request",
        detail: "Unhide this artifact before you share it.",
      });
    }
    const freshShareId = base64UrlEncode(
      yield* random.randomBytes(SHARE_ID_BYTES).pipe(Effect.orDie),
    );
    const nowAt = yield* DateTime.now;
    const now = DateTime.formatIso(nowAt);
    const expiresAt = DateTime.formatIso(
      DateTime.add(nowAt, { milliseconds: ARTIFACT_SHARE_TTL_MS }),
    );
    // A live share keeps its id, so the link stays the same across versions. An expired link
    // stays dead and gets a new one.
    const rows = yield* sql<ShareRow>`
      INSERT INTO artifact_shares (
        share_id, thread_id, artifact_id, version, created_at, updated_at, expires_at
      ) VALUES (
        ${freshShareId}, ${input.threadId}, ${input.artifactId}, ${input.version},
        ${now}, ${now}, ${expiresAt}
      )
      ON CONFLICT (thread_id, artifact_id) DO UPDATE SET
        share_id = CASE
          WHEN artifact_shares.expires_at > ${now} THEN artifact_shares.share_id
          ELSE excluded.share_id
        END,
        created_at = CASE
          WHEN artifact_shares.expires_at > ${now} THEN artifact_shares.created_at
          ELSE excluded.created_at
        END,
        version = excluded.version,
        updated_at = excluded.updated_at,
        expires_at = excluded.expires_at
      RETURNING *
    `.pipe(Effect.mapError((cause) => storageError("Failed to save the artifact share.", cause)));
    return yield* shareResult(rows[0]!, source);
  });

  const getUrls = Effect.fn("ArtifactShareService.getUrls")(function* (
    input: ArtifactShareGetUrlsInput,
  ) {
    const rows = yield* sql<ShareRow>`
      SELECT * FROM artifact_shares WHERE share_id = ${input.shareId}
    `.pipe(Effect.mapError((cause) => storageError("Failed to read the artifact share.", cause)));
    const row = rows[0];
    const now = DateTime.formatIso(yield* DateTime.now);
    if (!row || row.expires_at <= now) return yield* unavailable();
    if (!(yield* isShareable(row.thread_id, row.artifact_id))) return yield* unavailable();
    // Refuses a rolled back version.
    const source = yield* artifacts
      .readSource({
        threadId: ThreadId.make(row.thread_id),
        artifactId: ArtifactId.make(row.artifact_id),
        version: row.version,
        limit: 1,
      })
      .pipe(Effect.mapError(fromArtifactError));
    return yield* shareResult(row, source);
  });

  const list = Effect.gen(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    const rows = yield* sql<ShareRow & { readonly title: string; readonly kind: string }>`
      SELECT s.*, v.title, v.kind
      FROM artifact_shares AS s
      INNER JOIN orchestration_v2_projection_threads AS t
        ON t.thread_id = s.thread_id AND t.deleted_at IS NULL
      INNER JOIN orchestration_v2_projection_artifact_versions AS v
        ON v.thread_id = s.thread_id
          AND v.artifact_id = s.artifact_id
          AND v.version = s.version
      WHERE s.expires_at > ${now}
      ORDER BY s.updated_at DESC
    `.pipe(Effect.mapError((cause) => storageError("Failed to list artifact shares.", cause)));
    return {
      shares: rows.map((row) => ({
        shareId: ArtifactShareId.make(row.share_id),
        threadId: ThreadId.make(row.thread_id),
        artifactId: ArtifactId.make(row.artifact_id),
        version: row.version,
        title: row.title,
        kind: row.kind as ArtifactSharesListResult["shares"][number]["kind"],
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        expiresAt: row.expires_at,
      })),
    } satisfies ArtifactSharesListResult;
  });

  const revoke = Effect.fn("ArtifactShareService.revoke")(function* (
    input: ArtifactShareRevokeInput,
  ) {
    yield* sql`DELETE FROM artifact_shares WHERE share_id = ${input.shareId}`.pipe(
      Effect.mapError((cause) => storageError("Failed to stop sharing.", cause)),
    );
  });

  const readPublic = Effect.fn("ArtifactShareService.readPublic")(
    function* (token: string) {
      const [shareId, signature, extra] = token.split(".");
      if (!shareId || !signature || extra !== undefined) return yield* unavailable();
      if (!(yield* signer.verify(signatureInput(shareId), signature))) {
        return yield* unavailable();
      }
      const rows = yield* sql<ShareRow>`
        SELECT * FROM artifact_shares WHERE share_id = ${shareId}
      `;
      const row = rows[0];
      const now = DateTime.formatIso(yield* DateTime.now);
      if (!row || row.expires_at <= now) return yield* unavailable();
      if (!(yield* isShareable(row.thread_id, row.artifact_id))) return yield* unavailable();
      const target = {
        threadId: ThreadId.make(row.thread_id),
        artifactId: ArtifactId.make(row.artifact_id),
        version: row.version,
      };
      // Both reads refuse a rolled back version.
      const source = yield* artifacts.readSource({
        ...target,
        limit: PUBLIC_ARTIFACT_MAX_CONTENT_BYTES,
      });
      const document = artifactHasCompiledDocument(source.kind)
        ? yield* artifacts.readDocument(target)
        : null;
      return {
        title: source.title,
        kind: source.kind,
        ...(source.language !== undefined ? { language: source.language } : {}),
        version: source.version,
        content: source.content,
        ...(document !== null ? { shellHtml: document.shellHtml } : {}),
        vendorAssets: document?.vendorAssets ?? [],
      } satisfies PublicArtifactReadResult;
    },
    // A stranger learns nothing about why: a storage failure reads like a revoked link.
    Effect.mapError(unavailable),
  );

  const importIntoThread = Effect.fn("ArtifactShareService.importIntoThread")(function* (
    input: ThreadArtifactImportInput,
  ) {
    const { source } = input;
    if (Buffer.byteLength(source.content, "utf8") > PUBLIC_ARTIFACT_MAX_CONTENT_BYTES) {
      return yield* new ArtifactShareError({
        code: "invalid_request",
        detail: "The artifact is larger than 2 MiB.",
      });
    }
    const threads = yield* sql`
      SELECT 1 FROM orchestration_v2_projection_threads
      WHERE thread_id = ${input.threadId} AND deleted_at IS NULL
    `.pipe(Effect.mapError((cause) => storageError("Failed to read the thread.", cause)));
    if (threads.length === 0) {
      return yield* new ArtifactShareError({ code: "not_found", detail: "Thread not found." });
    }
    // No id and no compiled document: this server compiles the source as a new artifact.
    const published = yield* artifacts
      .publish({
        threadId: input.threadId,
        kind: source.kind,
        title: source.title,
        language: source.language,
        content: source.content,
        allowLocalPath: false,
      })
      .pipe(Effect.mapError(fromArtifactError));
    return { head: published.head } satisfies ThreadArtifactImportResult;
  });

  return ArtifactShareService.of({
    create,
    list,
    getUrls,
    revoke,
    readPublic,
    importIntoThread,
  });
});

export const layer = Layer.effect(ArtifactShareService, make);
