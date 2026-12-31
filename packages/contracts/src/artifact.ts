import * as Schema from "effect/Schema";

import {
  ArtifactId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

export const ARTIFACT_MAX_TITLE_LENGTH = 200;
export const ARTIFACT_MAX_NOTE_LENGTH = 400;
export const ARTIFACT_MAX_LANGUAGE_LENGTH = 48;
export const ARTIFACT_MAX_SOURCE_BYTES = 2 * 1024 * 1024;
export const ARTIFACT_SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export const ArtifactKind = Schema.Literals([
  "react",
  "html",
  "svg",
  "mermaid",
  "markdown",
  "code",
]);
export type ArtifactKind = typeof ArtifactKind.Type;

export const ArtifactVendorLib = Schema.Literals([
  "react",
  "lucide-react",
  "recharts",
  "d3",
  "mermaid",
]);
export type ArtifactVendorLib = typeof ArtifactVendorLib.Type;

export const ArtifactEdit = Schema.Struct({
  oldText: Schema.String.check(Schema.isMinLength(1)),
  newText: Schema.String,
  replaceAll: Schema.optionalKey(Schema.Boolean),
});
export type ArtifactEdit = typeof ArtifactEdit.Type;

export const ArtifactVersion = Schema.Struct({
  artifactId: ArtifactId,
  version: PositiveInt,
  kind: ArtifactKind,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(ARTIFACT_MAX_TITLE_LENGTH)),
  language: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isMaxLength(ARTIFACT_MAX_LANGUAGE_LENGTH)),
  ),
  note: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isMaxLength(ARTIFACT_MAX_NOTE_LENGTH)),
  ),
  sourceAttachmentId: TrimmedNonEmptyString,
  documentAttachmentId: Schema.optionalKey(TrimmedNonEmptyString),
  vendorLibs: Schema.Array(ArtifactVendorLib),
  sizeBytes: NonNegativeInt,
  sourceThreadId: ThreadId,
  runId: Schema.NullOr(RunId),
  anchorRunId: Schema.NullOr(RunId),
  restoredFromVersion: Schema.optionalKey(PositiveInt),
  createdAt: IsoDateTime,
});
export type ArtifactVersion = typeof ArtifactVersion.Type;

export const ArtifactHead = Schema.Struct({
  id: ArtifactId,
  threadId: ThreadId,
  latest: ArtifactVersion,
  versionCount: PositiveInt,
  hiddenAt: Schema.NullOr(IsoDateTime),
});
export type ArtifactHead = typeof ArtifactHead.Type;

export const ThreadArtifactsListInput = Schema.Struct({
  threadId: ThreadId,
  includeHidden: Schema.optionalKey(Schema.Boolean),
});
export type ThreadArtifactsListInput = typeof ThreadArtifactsListInput.Type;

export const ThreadArtifactsListResult = Schema.Struct({
  threadId: ThreadId,
  artifacts: Schema.Array(ArtifactHead),
});
export type ThreadArtifactsListResult = typeof ThreadArtifactsListResult.Type;

export const EnvironmentArtifactHead = Schema.Struct({
  ...ArtifactHead.fields,
  threadTitle: Schema.String,
});
export type EnvironmentArtifactHead = typeof EnvironmentArtifactHead.Type;

export const EnvironmentArtifactsListInput = Schema.Struct({
  includeHidden: Schema.optionalKey(Schema.Boolean),
  limit: Schema.optionalKey(PositiveInt.check(Schema.isLessThanOrEqualTo(200))),
});
export type EnvironmentArtifactsListInput = typeof EnvironmentArtifactsListInput.Type;

export const EnvironmentArtifactsListResult = Schema.Struct({
  artifacts: Schema.Array(EnvironmentArtifactHead),
});
export type EnvironmentArtifactsListResult = typeof EnvironmentArtifactsListResult.Type;

export const ThreadArtifactVersionsInput = Schema.Struct({
  threadId: ThreadId,
  artifactId: ArtifactId,
  limit: Schema.optionalKey(PositiveInt.check(Schema.isLessThanOrEqualTo(200))),
  beforeVersion: Schema.optionalKey(PositiveInt),
});
export type ThreadArtifactVersionsInput = typeof ThreadArtifactVersionsInput.Type;

export const ThreadArtifactVersionsResult = Schema.Struct({
  threadId: ThreadId,
  artifactId: ArtifactId,
  versions: Schema.Array(ArtifactVersion),
  hasMore: Schema.Boolean,
});
export type ThreadArtifactVersionsResult = typeof ThreadArtifactVersionsResult.Type;

export const ThreadArtifactSourceInput = Schema.Struct({
  threadId: ThreadId,
  artifactId: ArtifactId,
  version: Schema.optionalKey(PositiveInt),
  offset: Schema.optionalKey(NonNegativeInt),
  limit: Schema.optionalKey(
    PositiveInt.check(Schema.isLessThanOrEqualTo(ARTIFACT_MAX_SOURCE_BYTES)),
  ),
});
export type ThreadArtifactSourceInput = typeof ThreadArtifactSourceInput.Type;

export const ThreadArtifactSourceResult = Schema.Struct({
  threadId: ThreadId,
  artifactId: ArtifactId,
  version: PositiveInt,
  kind: ArtifactKind,
  title: TrimmedNonEmptyString,
  language: Schema.optionalKey(TrimmedNonEmptyString),
  content: Schema.String,
  totalBytes: NonNegativeInt,
  offset: NonNegativeInt,
  truncated: Schema.Boolean,
});
export type ThreadArtifactSourceResult = typeof ThreadArtifactSourceResult.Type;

export const ThreadArtifactDocumentInput = Schema.Struct({
  threadId: ThreadId,
  artifactId: ArtifactId,
  version: Schema.optionalKey(PositiveInt),
});
export type ThreadArtifactDocumentInput = typeof ThreadArtifactDocumentInput.Type;

export const ArtifactVendorAssetRef = Schema.Struct({
  lib: ArtifactVendorLib,
  hash: TrimmedNonEmptyString,
  url: TrimmedNonEmptyString,
});
export type ArtifactVendorAssetRef = typeof ArtifactVendorAssetRef.Type;

export const ThreadArtifactDocumentResult = Schema.Struct({
  threadId: ThreadId,
  artifactId: ArtifactId,
  version: PositiveInt,
  kind: ArtifactKind,
  title: TrimmedNonEmptyString,
  shellHtml: Schema.String,
  vendorAssets: Schema.Array(ArtifactVendorAssetRef),
});
export type ThreadArtifactDocumentResult = typeof ThreadArtifactDocumentResult.Type;

export const ThreadArtifactDiffInput = Schema.Struct({
  threadId: ThreadId,
  artifactId: ArtifactId,
  fromVersion: PositiveInt,
  toVersion: PositiveInt,
});
export type ThreadArtifactDiffInput = typeof ThreadArtifactDiffInput.Type;

export const ThreadArtifactDiffResult = Schema.Struct({
  threadId: ThreadId,
  artifactId: ArtifactId,
  fromVersion: PositiveInt,
  toVersion: PositiveInt,
  unifiedDiff: Schema.String,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
});
export type ThreadArtifactDiffResult = typeof ThreadArtifactDiffResult.Type;

export const ThreadArtifactRestoreInput = Schema.Struct({
  threadId: ThreadId,
  artifactId: ArtifactId,
  version: PositiveInt,
});
export type ThreadArtifactRestoreInput = typeof ThreadArtifactRestoreInput.Type;

export const ThreadArtifactRestoreResult = Schema.Struct({
  head: ArtifactHead,
});
export type ThreadArtifactRestoreResult = typeof ThreadArtifactRestoreResult.Type;

export const ThreadArtifactSetVisibilityInput = Schema.Struct({
  threadId: ThreadId,
  artifactId: ArtifactId,
  hidden: Schema.Boolean,
});
export type ThreadArtifactSetVisibilityInput = typeof ThreadArtifactSetVisibilityInput.Type;

export const ThreadArtifactSetVisibilityResult = Schema.Struct({
  head: ArtifactHead,
});
export type ThreadArtifactSetVisibilityResult = typeof ThreadArtifactSetVisibilityResult.Type;

export const ArtifactErrorCode = Schema.Literals([
  "not_found",
  "version_conflict",
  "invalid_request",
  "compile_error",
  "capability_denied",
  "storage_error",
]);
export type ArtifactErrorCode = typeof ArtifactErrorCode.Type;

export class ArtifactError extends Schema.TaggedError<ArtifactError>()("ArtifactError", {
  code: ArtifactErrorCode,
  detail: Schema.String,
  currentVersion: Schema.optionalKey(PositiveInt),
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}
