import type {
  ArtifactHead,
  ArtifactKind,
  ArtifactVendorAssetRef,
  ArtifactVendorLib,
  ArtifactVersion,
  EnvironmentArtifactHead,
  ThreadArtifactDocumentResult,
} from "@t3tools/contracts/artifact";
import {
  ARTIFACT_SHARE_READ_ROUTE,
  PUBLIC_ARTIFACT_MAX_CONTENT_BYTES,
  PublicArtifactReadResult,
  PublicArtifactSource,
  type ArtifactShareRecord,
} from "@t3tools/contracts/artifactShare";
import type { ArtifactId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  artifactDownloadFileName,
  assembleArtifactHtml,
  parseArtifactShareUrl,
} from "@t3tools/shared/artifact";
import * as Schema from "effect/Schema";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createArtifactEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    subscribeList: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-stream:artifacts:list",
      tag: WS_METHODS.threadArtifactsSubscribe,
    }),
    subscribeEnvironmentList: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-stream:artifacts:environment-list",
      tag: WS_METHODS.environmentArtifactsSubscribe,
    }),
    listEnvironmentQuery: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:artifacts:environment-list",
      tag: WS_METHODS.environmentArtifactsList,
    }),
    listQuery: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:artifacts:list",
      tag: WS_METHODS.threadArtifactsList,
    }),
    versionsQuery: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:artifacts:versions",
      tag: WS_METHODS.threadArtifactsVersions,
    }),
    readSourceQuery: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:artifacts:source",
      tag: WS_METHODS.threadArtifactsReadSource,
    }),
    readDocumentQuery: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:artifacts:document",
      tag: WS_METHODS.threadArtifactsReadDocument,
    }),
    diffQuery: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:artifacts:diff",
      tag: WS_METHODS.threadArtifactsDiff,
    }),
    restore: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:artifacts:restore",
      tag: WS_METHODS.threadArtifactsRestore,
    }),
    setVisibility: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:artifacts:set-visibility",
      tag: WS_METHODS.threadArtifactsSetVisibility,
    }),
    listSharesQuery: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:artifacts:shares",
      tag: WS_METHODS.artifactSharesList,
    }),
    createShare: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:artifacts:create-share",
      tag: WS_METHODS.artifactSharesCreate,
    }),
    revokeShare: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:artifacts:revoke-share",
      tag: WS_METHODS.artifactSharesRevoke,
    }),
    importArtifact: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:artifacts:import",
      tag: WS_METHODS.threadArtifactsImport,
    }),
  };
}

export type ArtifactPanelTab = "preview" | "code" | "changes";

export interface ArtifactViewSelection {
  readonly mode: "latest" | "pinned";
  readonly pinnedVersion: number | null;
  readonly activeTab: ArtifactPanelTab;
  readonly dismissed: boolean;
}

const DEFAULT_ARTIFACT_VIEW_SELECTION: ArtifactViewSelection = {
  mode: "latest",
  pinnedVersion: null,
  activeTab: "preview",
  dismissed: false,
};

export interface ResolvedArtifactView {
  readonly artifactId: ArtifactId;
  readonly selectedVersion: number;
  readonly latestVersion: number;
  readonly isPinnedToOlder: boolean;
  readonly newerVersionAvailable: number | null;
  readonly activeTab: ArtifactPanelTab;
  readonly dismissed: boolean;
}

/** Resolves which version an artifact viewer should display given live heads and local selection. */
export function resolveArtifactView(
  head: ArtifactHead,
  selection: ArtifactViewSelection | undefined,
): ResolvedArtifactView {
  const current = selection ?? DEFAULT_ARTIFACT_VIEW_SELECTION;
  const latestVersion = head.latest.version;
  const isPinned =
    current.mode === "pinned" &&
    current.pinnedVersion !== null &&
    current.pinnedVersion < latestVersion;
  const selectedVersion = isPinned ? current.pinnedVersion! : latestVersion;
  return {
    artifactId: head.id,
    selectedVersion,
    latestVersion,
    isPinnedToOlder: isPinned,
    newerVersionAvailable: isPinned ? latestVersion : null,
    activeTab: current.activeTab,
    dismissed: current.dismissed,
  };
}

export function selectArtifactVersion(
  selection: ArtifactViewSelection | undefined,
  version: number,
  latestVersion: number,
): ArtifactViewSelection {
  const base = selection ?? DEFAULT_ARTIFACT_VIEW_SELECTION;
  if (version >= latestVersion) {
    return { ...base, mode: "latest", pinnedVersion: null };
  }
  return { ...base, mode: "pinned", pinnedVersion: version };
}

export function jumpToLatestArtifactVersion(
  selection: ArtifactViewSelection | undefined,
): ArtifactViewSelection {
  const base = selection ?? DEFAULT_ARTIFACT_VIEW_SELECTION;
  return { ...base, mode: "latest", pinnedVersion: null };
}

export function setArtifactPanelTab(
  selection: ArtifactViewSelection | undefined,
  activeTab: ArtifactPanelTab,
): ArtifactViewSelection {
  const base = selection ?? DEFAULT_ARTIFACT_VIEW_SELECTION;
  return { ...base, activeTab };
}

export function dismissArtifactProactiveOpen(
  selection: ArtifactViewSelection | undefined,
): ArtifactViewSelection {
  const base = selection ?? DEFAULT_ARTIFACT_VIEW_SELECTION;
  return { ...base, dismissed: true };
}

export function reopenArtifact(
  selection: ArtifactViewSelection | undefined,
): ArtifactViewSelection {
  const base = selection ?? DEFAULT_ARTIFACT_VIEW_SELECTION;
  return { ...base, dismissed: false };
}

/** True when a newly published artifact should open proactively on Web/Desktop. */
export function shouldAutoOpenArtifact(input: {
  readonly previousHeads: ReadonlyArray<ArtifactHead>;
  readonly nextHead: ArtifactHead;
  readonly selection: ArtifactViewSelection | undefined;
}): boolean {
  if (input.nextHead.hiddenAt !== null) return false;
  if (input.selection?.dismissed) return false;
  return !input.previousHeads.some((head) => head.id === input.nextHead.id);
}

/** Returns the previous version number to diff against in the Changes tab, or null if only v1 exists. */
export function previousArtifactVersion(
  versions: ReadonlyArray<ArtifactVersion>,
  selectedVersion: number,
): number | null {
  const sorted = [...versions].sort((a, b) => b.version - a.version);
  const previous = sorted.find((entry) => entry.version < selectedVersion);
  return previous?.version ?? null;
}

const ARTIFACT_KIND_BADGES: Readonly<Record<ArtifactKind, string>> = {
  react: "TSX",
  html: "HTML",
  svg: "SVG",
  mermaid: "Mermaid",
  markdown: "Markdown",
  code: "SRC",
};

export function artifactKindLabel(kind: ArtifactKind): string {
  return ARTIFACT_KIND_BADGES[kind];
}

/**
 * In-memory vendor chunk cache keyed by `(origin, lib, hash)`.
 * Fetches happen from the host/app origin so HTTP `Cache-Control: immutable` hits 100%
 * instead of being defeated by Chromium's opaque-origin sandbox cache partitioning.
 */
export interface ArtifactVendorFetcher {
  readonly fetchText: (absoluteOrRelativeUrl: string) => Promise<string>;
}

const globalVendorCache = new Map<string, Promise<string>>();

export async function assembleArtifactDocument(input: {
  readonly document: Pick<ThreadArtifactDocumentResult, "shellHtml" | "vendorAssets">;
  readonly resolveUrl: (relativeUrl: string) => string;
  readonly fetcher: ArtifactVendorFetcher;
}): Promise<string> {
  if (input.document.vendorAssets.length === 0) {
    return input.document.shellHtml;
  }
  const entries = await Promise.all(
    input.document.vendorAssets.map(async (asset: ArtifactVendorAssetRef) => {
      const fullUrl = input.resolveUrl(asset.url);
      const cacheKey = `${fullUrl}::${asset.hash}`;
      let pending = globalVendorCache.get(cacheKey);
      if (pending === undefined) {
        pending = input.fetcher.fetchText(fullUrl).catch((error) => {
          globalVendorCache.delete(cacheKey);
          throw error;
        });
        globalVendorCache.set(cacheKey, pending);
      }
      const code = await pending;
      return [asset.lib, code] as const;
    }),
  );
  const codeMap: Partial<Record<ArtifactVendorLib, string>> = {};
  for (const [lib, code] of entries) {
    codeMap[lib] = code;
  }
  return assembleArtifactHtml(input.document.shellHtml, codeMap);
}

/** Extracts an artifact publish reference from a completed `artifact_publish` dynamic tool output. */
export interface ArtifactPublishToolSummary {
  readonly id: ArtifactId;
  readonly version: number;
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly status: "created" | "updated";
  readonly sizeBytes: number;
}

export function readArtifactPublishToolOutput(output: unknown): ArtifactPublishToolSummary | null {
  if (typeof output !== "object" || output === null) return null;
  const candidate = (output as Record<string, unknown>).artifact;
  if (typeof candidate !== "object" || candidate === null) return null;
  const { id, version, kind, title, status, sizeBytes } = candidate as Record<string, unknown>;
  if (
    typeof id !== "string" ||
    id.length === 0 ||
    typeof version !== "number" ||
    !Number.isInteger(version) ||
    version < 1 ||
    typeof title !== "string" ||
    (kind !== "react" &&
      kind !== "html" &&
      kind !== "svg" &&
      kind !== "mermaid" &&
      kind !== "markdown" &&
      kind !== "code") ||
    (status !== "created" && status !== "updated") ||
    typeof sizeBytes !== "number"
  ) {
    return null;
  }
  return {
    id: id as ArtifactId,
    version,
    kind,
    title,
    status,
    sizeBytes,
  };
}

/** Filters environment-wide artifact heads by free-text query and visibility. */
export function filterEnvironmentArtifacts(
  artifacts: ReadonlyArray<EnvironmentArtifactHead>,
  query: string,
  includeHidden: boolean,
): ReadonlyArray<EnvironmentArtifactHead> {
  const normalized = query.trim().toLowerCase();
  return artifacts.filter((head) => {
    if (!includeHidden && head.hiddenAt !== null) return false;
    if (normalized.length === 0) return true;
    return (
      head.latest.title.toLowerCase().includes(normalized) ||
      head.id.toLowerCase().includes(normalized) ||
      head.threadTitle.toLowerCase().includes(normalized) ||
      artifactKindLabel(head.latest.kind).toLowerCase().includes(normalized)
    );
  });
}

/** Returns the newest visible artifact creation timestamp, or null when none exist. */
export function latestArtifactTimestamp(
  artifacts: ReadonlyArray<EnvironmentArtifactHead>,
): string | null {
  let newest: string | null = null;
  for (const head of artifacts) {
    if (head.hiddenAt !== null) continue;
    if (newest === null || head.latest.createdAt > newest) {
      newest = head.latest.createdAt;
    }
  }
  return newest;
}

/** Counts visible artifacts published after `lastSeenCreatedAt`. */
export function countUnseenArtifacts(
  artifacts: ReadonlyArray<EnvironmentArtifactHead>,
  lastSeenCreatedAt: string | null,
): number {
  if (lastSeenCreatedAt === null) return 0;
  let count = 0;
  for (const head of artifacts) {
    if (head.hiddenAt !== null) continue;
    if (head.latest.createdAt > lastSeenCreatedAt) count += 1;
  }
  return count;
}

export { parseArtifactShareUrl };

export function findArtifactShare(
  shares: ReadonlyArray<ArtifactShareRecord>,
  threadId: ThreadId,
  artifactId: ArtifactId,
): ArtifactShareRecord | null {
  return (
    shares.find((share) => share.threadId === threadId && share.artifactId === artifactId) ?? null
  );
}

const decodeSharedArtifact = Schema.decodeUnknownSync(PublicArtifactReadResult);

export async function fetchSharedArtifactPayload(
  shareUrl: string,
  signal?: AbortSignal,
): Promise<PublicArtifactReadResult> {
  const link = parseArtifactShareUrl(shareUrl);
  if (link === null) throw new Error("Not an artifact share link.");
  // oxlint-disable-next-line effecttsgo/global-fetch -- the public share page and import run without a session or Effect runtime
  const response = await fetch(`${link.origin}${ARTIFACT_SHARE_READ_ROUTE}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: link.token }),
    credentials: "omit",
    referrerPolicy: "no-referrer",
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new Error("Artifact share is not available.");
  return decodeSharedArtifact(await response.json());
}

/** The portable form of a shared artifact, for import and `.t3artifact.json` export. */
export function toPublicArtifactSource(artifact: PublicArtifactReadResult): PublicArtifactSource {
  return {
    schemaVersion: 1,
    title: artifact.title,
    kind: artifact.kind,
    ...(artifact.language !== undefined ? { language: artifact.language } : {}),
    content: artifact.content,
  };
}

export function artifactExportFileName(title: string): string {
  return artifactDownloadFileName(title, "markdown", "source").replace(/\.md$/, ".t3artifact.json");
}

const decodeArtifactFile = Schema.decodeUnknownSync(Schema.fromJsonString(PublicArtifactSource));

/** Reads an exported `.t3artifact.json` file, or null when it is not one or is too large. */
export function parsePublicArtifactFile(text: string): PublicArtifactSource | null {
  try {
    const source = decodeArtifactFile(text);
    return new TextEncoder().encode(source.content).length <= PUBLIC_ARTIFACT_MAX_CONTENT_BYTES
      ? source
      : null;
  } catch {
    return null;
  }
}
