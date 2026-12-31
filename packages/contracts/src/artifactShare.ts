import * as Schema from "effect/Schema";

import {
  ARTIFACT_MAX_LANGUAGE_LENGTH,
  ARTIFACT_MAX_TITLE_LENGTH,
  ArtifactHead,
  ArtifactKind,
  ArtifactVendorAssetRef,
} from "./artifact.ts";
import {
  ArtifactId,
  ArtifactShareId,
  IsoDateTime,
  PositiveInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

/**
 * A public artifact share lets anyone holding the link read one version of one artifact.
 * The server stores only the share row; the token is derived from the share id with a server key.
 */
export const ARTIFACT_SHARE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const ARTIFACT_SHARE_PAGE_ROUTE = "/shared-artifact";
export const ARTIFACT_SHARE_READ_ROUTE = "/api/artifact-share/read";
export const PUBLIC_ARTIFACT_MAX_CONTENT_BYTES = 2 * 1024 * 1024;

export const ArtifactShareReach = Schema.Literals(["connect", "tailnet", "lan", "local"]);
export type ArtifactShareReach = typeof ArtifactShareReach.Type;

export const ArtifactShareUrl = Schema.Struct({
  reach: ArtifactShareReach,
  url: TrimmedNonEmptyString,
});
export type ArtifactShareUrl = typeof ArtifactShareUrl.Type;

export const ArtifactShareRecord = Schema.Struct({
  shareId: ArtifactShareId,
  threadId: ThreadId,
  artifactId: ArtifactId,
  version: PositiveInt,
  title: TrimmedNonEmptyString,
  kind: ArtifactKind,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  expiresAt: IsoDateTime,
});
export type ArtifactShareRecord = typeof ArtifactShareRecord.Type;

export const ArtifactShareCreateInput = Schema.Struct({
  threadId: ThreadId,
  artifactId: ArtifactId,
  version: PositiveInt,
});
export type ArtifactShareCreateInput = typeof ArtifactShareCreateInput.Type;

export const ArtifactShareCreateResult = Schema.Struct({
  share: ArtifactShareRecord,
  token: TrimmedNonEmptyString,
  urls: Schema.Array(ArtifactShareUrl),
});
export type ArtifactShareCreateResult = typeof ArtifactShareCreateResult.Type;

/** Reads an existing share's links. It never changes the published version or the expiry. */
export const ArtifactShareGetUrlsInput = Schema.Struct({ shareId: ArtifactShareId });
export type ArtifactShareGetUrlsInput = typeof ArtifactShareGetUrlsInput.Type;

export const ArtifactSharesListResult = Schema.Struct({
  shares: Schema.Array(ArtifactShareRecord),
});
export type ArtifactSharesListResult = typeof ArtifactSharesListResult.Type;

export const ArtifactShareRevokeInput = Schema.Struct({ shareId: ArtifactShareId });
export type ArtifactShareRevokeInput = typeof ArtifactShareRevokeInput.Type;

/** The portable form of an artifact: what a `.t3artifact.json` file holds and an import accepts. */
export const PublicArtifactSource = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(ARTIFACT_MAX_TITLE_LENGTH)),
  kind: ArtifactKind,
  language: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isMaxLength(ARTIFACT_MAX_LANGUAGE_LENGTH)),
  ),
  content: Schema.String,
});
export type PublicArtifactSource = typeof PublicArtifactSource.Type;

/** Everything an anonymous reader gets. No thread, run, attachment, or path data. */
export const PublicArtifactReadResult = Schema.Struct({
  title: TrimmedNonEmptyString,
  kind: ArtifactKind,
  language: Schema.optionalKey(TrimmedNonEmptyString),
  version: PositiveInt,
  content: Schema.String,
  shellHtml: Schema.optionalKey(Schema.String),
  vendorAssets: Schema.Array(ArtifactVendorAssetRef),
});
export type PublicArtifactReadResult = typeof PublicArtifactReadResult.Type;

export const ThreadArtifactImportInput = Schema.Struct({
  threadId: ThreadId,
  source: PublicArtifactSource,
});
export type ThreadArtifactImportInput = typeof ThreadArtifactImportInput.Type;

export const ThreadArtifactImportResult = Schema.Struct({ head: ArtifactHead });
export type ThreadArtifactImportResult = typeof ThreadArtifactImportResult.Type;

export const ArtifactShareErrorCode = Schema.Literals([
  "not_found",
  "invalid_request",
  "storage_error",
  "unauthorized",
]);
export type ArtifactShareErrorCode = typeof ArtifactShareErrorCode.Type;

export class ArtifactShareError extends Schema.TaggedError<ArtifactShareError>()(
  "ArtifactShareError",
  {
    code: ArtifactShareErrorCode,
    detail: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}
