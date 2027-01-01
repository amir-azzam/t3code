import {
  ARTIFACT_MAX_SOURCE_BYTES,
  type ArtifactHead,
  type ArtifactKind,
  type ArtifactVendorAssetRef,
  type ArtifactVendorLib,
  type ArtifactVersion,
  type EnvironmentArtifactHead,
  type ThreadArtifactDocumentResult,
} from "@t3tools/contracts/artifact";
import {
  ARTIFACT_SHARE_READ_ROUTE,
  PUBLIC_ARTIFACT_MAX_CONTENT_BYTES,
  PublicArtifactReadResult,
  PublicArtifactSource,
  type ArtifactSharesListResult,
  type ArtifactShareRecord,
  type ArtifactShareUrl,
} from "@t3tools/contracts/artifactShare";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  sessionGrantsScope,
  type AuthSessionState,
} from "@t3tools/contracts/auth";
import type { ArtifactId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  ARTIFACT_RUNTIME_ERROR_MESSAGE_TYPE,
  type ArtifactRuntimeError,
  parseArtifactRuntimeErrorMessage,
  artifactDownloadFileName,
  assembleArtifactHtml,
  parseArtifactShareUrl,
} from "@t3tools/shared/artifact";
import { isMachineLocalUrlHost } from "@t3tools/shared/hostClassification";
import { artifactContextRecord } from "@t3tools/shared/composerContextReferences";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentPresentation } from "../connection/presentation.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createArtifactEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const subscribeList = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-stream:artifacts:list",
    tag: WS_METHODS.threadArtifactsSubscribe,
  });
  const readSource = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:artifacts:source",
    tag: WS_METHODS.threadArtifactsReadSource,
  });
  return {
    subscribeList,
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
      // The list stream reports every publish, restore and rollback; history follows it.
      refreshTrigger: ({ environmentId, input }) => {
        const list = subscribeList({
          environmentId,
          input: { threadId: input.threadId, includeHidden: true },
        });
        return Atom.make((get) => {
          const head = Option.getOrUndefined(AsyncResult.value(get(list)))?.artifacts.find(
            (entry) => entry.id === input.artifactId,
          );
          return head ? `${head.latest.version}:${head.versionCount}` : null;
        });
      },
    }),
    /** Reads the whole source, so Source view, Copy and Download never cut it short. */
    readSourceQuery: (target: Parameters<typeof readSource>[0]) =>
      readSource({
        environmentId: target.environmentId,
        input: { limit: ARTIFACT_MAX_SOURCE_BYTES, ...target.input },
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
    getShareUrls: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:artifacts:share-urls",
      tag: WS_METHODS.artifactSharesGetUrls,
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
}

const DEFAULT_ARTIFACT_VIEW_SELECTION: ArtifactViewSelection = {
  mode: "latest",
  pinnedVersion: null,
  activeTab: "preview",
};

export interface ResolvedArtifactView {
  readonly artifactId: ArtifactId;
  readonly selectedVersion: number;
  readonly latestVersion: number;
  readonly isPinnedToOlder: boolean;
  readonly newerVersionAvailable: number | null;
  readonly activeTab: ArtifactPanelTab;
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
  };
}

/** The selection for a viewer opened at one version, such as from a sent `&` chip. */
export function pinnedArtifactSelection(
  version: number | undefined,
): ArtifactViewSelection | undefined {
  return version === undefined
    ? undefined
    : { ...DEFAULT_ARTIFACT_VIEW_SELECTION, mode: "pinned", pinnedVersion: version };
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

/** True when a newly published artifact should open proactively on Web/Desktop. */
export function shouldAutoOpenArtifact(input: {
  readonly previousHeads: ReadonlyArray<ArtifactHead>;
  readonly nextHead: ArtifactHead;
}): boolean {
  if (input.nextHead.hiddenAt !== null) return false;
  return !input.previousHeads.some((head) => head.id === input.nextHead.id);
}

/** Returns the previous version number to diff against in the Changes tab, or null if only v1 exists. */
export function previousArtifactVersion(
  versions: ReadonlyArray<ArtifactVersion>,
  selectedVersion: number,
): number | null {
  let previous: number | null = null;
  for (const { version } of versions) {
    if (version < selectedVersion && (previous === null || version > previous)) previous = version;
  }
  return previous;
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

export type ArtifactDocumentState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly html: string }
  | { readonly status: "error"; readonly error: string };

export async function loadAssembledArtifactDocument(
  document: Pick<ThreadArtifactDocumentResult, "shellHtml" | "vendorAssets">,
  httpBaseUrl?: string | null,
): Promise<ArtifactDocumentState> {
  try {
    const html = await assembleArtifactDocument({
      document,
      resolveUrl: (url) => (httpBaseUrl ? new URL(url, httpBaseUrl).href : url),
      fetcher: {
        fetchText: async (url) => {
          // oxlint-disable-next-line effecttsgo/global-fetch -- public runtime chunks are fetched by the host, outside the sandbox
          const response = await fetch(url);
          if (!response.ok) throw new Error(`Failed to load artifact runtime (${response.status})`);
          return response.text();
        },
      },
    });
    return { status: "ready", html };
  } catch (error) {
    return { status: "error", error: error instanceof Error ? error.message : String(error) };
  }
}

export function resolveSelectedArtifactVersion(
  head: ArtifactHead,
  versions: readonly ArtifactVersion[],
  selectedVersion: number,
): ArtifactVersion | null {
  return selectedVersion === head.latest.version
    ? head.latest
    : (versions.find((v) => v.version === selectedVersion) ?? null);
}

// A top-level WebView is its own parent. Forward the reporter's first message
// before any artifact script runs, including errors raised during initial load.
export function artifactWebViewHtml(html: string): string {
  const bridge = `<script>window.addEventListener("message", function (event) {
    if (event.source === window && event.data && event.data.type === "${ARTIFACT_RUNTIME_ERROR_MESSAGE_TYPE}") {
      window.ReactNativeWebView.postMessage(JSON.stringify(event.data));
    }
  });</script>`;
  return html.replace(/<script\b/i, (tag) => bridge + tag);
}

export function parseArtifactWebViewError(data: string): ArtifactRuntimeError | null {
  try {
    return parseArtifactRuntimeErrorMessage(JSON.parse(data));
  } catch {
    return null;
  }
}

export function resolveArtifactComparisonRange(
  versions: readonly ArtifactVersion[],
  selectedVersion: number,
  explicitFrom: number | null,
  explicitTo: number | null,
) {
  const has = (version: number | null): version is number =>
    versions.some((entry) => entry.version === version);
  const toVersion = has(explicitTo) ? explicitTo : selectedVersion;
  if (!has(toVersion)) return null;
  const fromVersion =
    has(explicitFrom) && explicitFrom !== toVersion
      ? explicitFrom
      : previousArtifactVersion(versions, toVersion);
  return fromVersion === null ? null : { fromVersion, toVersion };
}

function conciseRuntimeStack(message: string, stack: string): string {
  const lines = stack
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return "";
  const withoutDuplicateHeader = lines[0]?.includes(message) ? lines.slice(1) : lines;
  return withoutDuplicateHeader.slice(0, 2).join("\n");
}

export function buildArtifactErrorFixDraft(
  input: Parameters<typeof artifactContextRecord>[0] & { readonly error: ArtifactRuntimeError },
) {
  const { message, stack } = input.error;
  const topStack = conciseRuntimeStack(message, stack);
  return {
    text: [`Fix this runtime error in artifact v${input.version}:`, message, topStack]
      .filter(Boolean)
      .join("\n"),
    context: artifactContextRecord(input),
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

export function artifactShareAddresses(urls: readonly ArtifactShareUrl[]) {
  return urls.flatMap((entry) => {
    const link = parseArtifactShareUrl(entry.url);
    if (!link) return [];
    const { host, hostname } = new URL(link.origin);
    return [
      {
        url: entry.url,
        host,
        reach: isMachineLocalUrlHost(hostname) ? ("local" as const) : entry.reach,
      },
    ];
  });
}

/** The links another device can open. A loopback link only works on the server's own computer. */
export function reachableArtifactShareUrls(
  urls: ReadonlyArray<ArtifactShareUrl>,
): ReadonlyArray<ArtifactShareUrl & { readonly host: string }> {
  return artifactShareAddresses(urls).filter((entry) => entry.reach !== "local");
}

/** An artifact with a public link that still works, on one of several environments. */
export interface SharedArtifact extends ArtifactShareRecord {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly canStop: boolean;
}

export interface SharedArtifacts {
  readonly artifacts: ReadonlyArray<SharedArtifact>;
  /** Connected environments whose links could not be read. */
  readonly failed: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }>;
}

/** The public artifact links of several environments as one list, for Settings. */
export function createSharedArtifactsAtom(input: {
  readonly presentationsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, EnvironmentPresentation>>;
  readonly sessionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<AuthSessionState, unknown>>;
  readonly listShares: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: {};
  }) => Atom.Atom<AsyncResult.AsyncResult<ArtifactSharesListResult, unknown>>;
}): (environmentIds: ReadonlyArray<EnvironmentId>) => Atom.Atom<SharedArtifacts> {
  const family = Atom.family((ids: string) =>
    Atom.make((get): SharedArtifacts => {
      const presentations = get(input.presentationsAtom);
      const artifacts: SharedArtifact[] = [];
      const failed: Array<SharedArtifacts["failed"][number]> = [];
      for (const environmentId of JSON.parse(ids) as ReadonlyArray<EnvironmentId>) {
        const presentation = presentations.get(environmentId);
        if (
          presentation === undefined ||
          !presentation.entry.enabled ||
          presentation.connection.phase !== "connected" ||
          presentation.serverConfig?.environment.capabilities.artifactShares !== true
        ) {
          continue;
        }
        const session = AsyncResult.getOrElse(
          get(input.sessionStateAtom(environmentId)),
          () => null,
        );
        if (session === null || !sessionGrantsScope(session, AuthOrchestrationReadScope)) continue;
        const { label } = presentation.entry.target;
        const result = get(input.listShares({ environmentId, input: {} }));
        if (result._tag === "Failure") {
          failed.push({ environmentId, label });
          continue;
        }
        const canStop = sessionGrantsScope(session, AuthOrchestrationOperateScope);
        for (const share of AsyncResult.getOrElse(result, () => null)?.shares ?? []) {
          artifacts.push({
            ...share,
            key: `${environmentId}:${share.shareId}`,
            environmentId,
            environmentLabel: label,
            canStop,
          });
        }
      }
      return { artifacts, failed };
    }).pipe(Atom.withLabel(`client:shared-artifacts:${ids}`)),
  );
  return (environmentIds) => family(JSON.stringify(environmentIds));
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
