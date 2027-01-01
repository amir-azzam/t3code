import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  artifactKindLabel,
  artifactWebViewHtml,
  buildArtifactErrorFixDraft,
  findArtifactShare,
  jumpToLatestArtifactVersion,
  loadAssembledArtifactDocument,
  parseArtifactWebViewError,
  pinnedArtifactSelection,
  previousArtifactVersion,
  reachableArtifactShareUrls,
  resolveArtifactComparisonRange,
  resolveArtifactView,
  resolveSelectedArtifactVersion,
  selectArtifactVersion,
  setArtifactPanelTab,
  type ArtifactDocumentState,
  type ArtifactPanelTab,
  type ArtifactViewSelection,
} from "@t3tools/client-runtime/state/artifacts";
import type { ArtifactShareUrl } from "@t3tools/contracts/artifactShare";
import { ArtifactId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ARTIFACT_VIEWPORT_PRESETS,
  artifactHasCompiledDocument,
  computeArtifactViewportFrame,
  parseUnifiedDiffLines,
  type ArtifactRuntimeError,
  type ArtifactViewport,
} from "@t3tools/shared/artifact";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { htmlRenderThemeMessage } from "@t3tools/shared/htmlRender";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { MobileEnrichedMarkdownText } from "../../native/EnrichedMarkdownText";
import { artifactEnvironment } from "../../state/artifacts";
import { useEnvironmentQuery } from "../../state/query";
import { environmentSession } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  getComposerDraftSnapshot,
  insertComposerDraftContext,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { useHtmlRenderTheme } from "./HtmlRenderWebView";
import { useReturnToThread } from "./thread-inspector-navigation";

type ArtifactScreenProps = StaticScreenProps<{
  readonly environmentId: string;
  readonly threadId: string;
  readonly artifactId: string;
  readonly title?: string;
  /** Opens pinned to this version. A link gives it as text. */
  readonly version?: number | string;
}>;

export function ArtifactScreen({ route }: ArtifactScreenProps) {
  const gt = useGT();
  const navigation = useNavigation();
  const returnToThread = useReturnToThread();
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const threadId = ThreadId.make(route.params.threadId);
  const artifactId = ArtifactId.make(route.params.artifactId);
  const theme = useHtmlRenderTheme();
  const webViewRef = useRef<WebView<object> | null>(null);
  const preparedConnection = useAtomValue(
    environmentSession.preparedConnectionValueAtom(environmentId),
  );
  const httpBaseUrl =
    preparedConnection._tag === "Some"
      ? preparedConnection.value.httpBaseUrl.replace(/\/$/, "")
      : "";

  const restoreArtifact = useAtomCommand(artifactEnvironment.restore, { reportFailure: false });
  const setArtifactVisibility = useAtomCommand(artifactEnvironment.setVisibility, {
    reportFailure: false,
  });
  const createShare = useAtomCommand(artifactEnvironment.createShare, { reportFailure: false });
  const revokeShare = useAtomCommand(artifactEnvironment.revokeShare, { reportFailure: false });
  const getShareUrls = useAtomCommand(artifactEnvironment.getShareUrls, { reportFailure: false });

  const canRestore = useAtomValue(artifactEnvironment.restore.permissionAtom(environmentId));
  const canHide = useAtomValue(artifactEnvironment.setVisibility.permissionAtom(environmentId));
  const canShare = useAtomValue(artifactEnvironment.createShare.permissionAtom(environmentId));
  const canRevoke = useAtomValue(artifactEnvironment.revokeShare.permissionAtom(environmentId));

  const sharesQuery = useEnvironmentQuery(
    artifactEnvironment.listSharesQuery({ environmentId, input: {} }),
  );
  const canGetUrls = useAtomValue(artifactEnvironment.getShareUrls.permissionAtom(environmentId));
  const sharesReady = sharesQuery.isSuccess && !sharesQuery.isPending;
  const share = findArtifactShare(sharesQuery.data?.shares ?? [], threadId, artifactId);

  const [selection, setSelection] = useState<ArtifactViewSelection | undefined>(() =>
    pinnedArtifactSelection(Number(route.params.version) || undefined),
  );
  const [viewport, setViewport] = useState<ArtifactViewport>("full");
  const [showShareSheet, setShowShareSheet] = useState(false);
  const [compareFrom, setCompareFrom] = useState<number | null>(null);
  const [compareTo, setCompareTo] = useState<number | null>(null);
  const [assembled, setAssembled] = useState<(ArtifactDocumentState & { key: string }) | null>(
    null,
  );
  const [runtimeError, setRuntimeError] = useState<{
    readonly key: string;
    readonly error: ArtifactRuntimeError;
  } | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [shareUrls, setShareUrls] = useState<ReturnType<typeof reachableArtifactShareUrls>>([]);
  const [mutating, setMutating] = useState(false);
  const windowDims = useWindowDimensions();
  const [previewSize, setPreviewSize] = useState({
    width: windowDims.width,
    height: windowDims.height,
  });

  const selectVersion = (version: number, latestVersion: number) => {
    setCompareFrom(null);
    setCompareTo(null);
    setSelection((prev) => selectArtifactVersion(prev, version, latestVersion));
  };

  const jumpToLatest = () => {
    setCompareFrom(null);
    setCompareTo(null);
    setSelection((prev) => jumpToLatestArtifactVersion(prev));
  };

  const listResult = useAtomValue(
    artifactEnvironment.subscribeList({
      environmentId,
      input: { threadId, includeHidden: true },
    }),
  );
  const head = AsyncResult.isSuccess(listResult)
    ? (listResult.value.artifacts.find((entry) => entry.id === artifactId) ?? null)
    : null;
  const resolved = head ? resolveArtifactView(head, selection) : null;
  const activeVersion = resolved?.selectedVersion;

  const versionsQuery = useEnvironmentQuery(
    artifactEnvironment.versionsQuery({
      environmentId,
      input: { threadId, artifactId, limit: 200 },
    }),
  );
  const recent = versionsQuery.data;
  const olderQuery = useEnvironmentQuery(
    recent?.hasMore && activeVersion && activeVersion <= (recent.versions.at(-1)?.version ?? 0)
      ? artifactEnvironment.versionsQuery({
          environmentId,
          input: { threadId, artifactId, limit: 200, beforeVersion: activeVersion + 1 },
        })
      : null,
  );
  const older = olderQuery.data;
  const versions =
    older && activeVersion && recent
      ? [...recent.versions.filter((entry) => entry.version > activeVersion), ...older.versions]
      : (recent?.versions ?? []);
  const selected =
    head && activeVersion !== undefined
      ? resolveSelectedArtifactVersion(head, versions, activeVersion)
      : null;

  const kind = selected?.kind;
  const title = selected?.title ?? route.params.title ?? gt`Artifact`;
  const isCompiledKind = kind !== undefined && artifactHasCompiledDocument(kind);
  const isResponsiveKind = kind === "react" || kind === "html";
  const rawTab: ArtifactPanelTab = resolved?.activeTab ?? "preview";
  const activeTab: ArtifactPanelTab = rawTab === "preview" && kind === "code" ? "code" : rawTab;

  const firstVersion = selected && previousArtifactVersion(versions, selected.version) === null;
  const comparison =
    selected && versions.length > 1
      ? resolveArtifactComparisonRange(
          versions,
          selected.version,
          compareFrom ?? (firstVersion ? selected.version : null),
          compareTo ?? (firstVersion ? (head?.latest.version ?? null) : null),
        )
      : null;

  const sourceQuery = useEnvironmentQuery(
    selected !== null && (activeTab === "code" || (activeTab === "preview" && !isCompiledKind))
      ? artifactEnvironment.readSourceQuery({
          environmentId,
          input: { threadId, artifactId, version: selected.version },
        })
      : null,
  );
  const documentQuery = useEnvironmentQuery(
    selected !== null && activeTab === "preview" && isCompiledKind
      ? artifactEnvironment.readDocumentQuery({
          environmentId,
          input: { threadId, artifactId, version: selected.version },
        })
      : null,
  );
  const diffQuery = useEnvironmentQuery(
    activeTab === "changes" && comparison !== null
      ? artifactEnvironment.diffQuery({
          environmentId,
          input: {
            threadId,
            artifactId,
            fromVersion: comparison.fromVersion,
            toVersion: comparison.toVersion,
          },
        })
      : null,
  );

  const documentData = documentQuery.data;
  const documentKey = documentData
    ? `${environmentId}:${threadId}:${documentData.artifactId}:${documentData.version}`
    : null;
  const assembledHtml =
    documentKey !== null && assembled?.key === documentKey && assembled.status === "ready"
      ? assembled.html
      : null;
  const assembleError =
    documentKey !== null && assembled?.key === documentKey && assembled.status === "error"
      ? assembled.error
      : null;
  if (runtimeError && runtimeError.key !== documentKey) setRuntimeError(null);
  const activeRuntimeError =
    documentKey !== null && runtimeError?.key === documentKey ? runtimeError.error : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches immutable host-origin vendor chunks and assembles sandboxed WebView HTML
  useEffect(() => {
    if (!documentData || !documentKey) return;
    let cancelled = false;
    void loadAssembledArtifactDocument(documentData, httpBaseUrl).then((state) => {
      if (!cancelled)
        setAssembled(
          state.status === "ready"
            ? { key: documentKey, status: "ready", html: artifactWebViewHtml(state.html) }
            : { key: documentKey, ...state },
        );
    });
    return () => {
      cancelled = true;
    };
  }, [documentData, documentKey, httpBaseUrl]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes theme updates into the sandboxed WebView
  useEffect(() => {
    if (!assembledHtml) return;
    webViewRef.current?.injectJavaScript(
      `window.postMessage(${JSON.stringify(htmlRenderThemeMessage(theme))}, "*"); true;`,
    );
  }, [assembledHtml, theme]);

  const handleRestore = async () => {
    if (!head || !selected || selected.version === head.latest.version || !canRestore) return;
    setMutating(true);
    setStatusMessage(null);
    const result = await restoreArtifact({
      environmentId,
      input: { threadId, artifactId, version: selected.version },
    });
    setMutating(false);
    if (result._tag === "Success") {
      jumpToLatest();
      setStatusMessage(gt`Restored version`);
    } else {
      setStatusMessage(gt`Could not restore the artifact.`);
    }
  };

  const showShareUrls = (urls: ReadonlyArray<ArtifactShareUrl>) => {
    const reachable = reachableArtifactShareUrls(urls);
    setShareUrls(reachable);
    setShowShareSheet(true);
    setStatusMessage(
      reachable.length > 0
        ? gt`Tap a link to copy it.`
        : gt`No other device can open this link. Set up remote access first.`,
    );
  };

  const handleShare = async (version: number) => {
    if (!sharesReady || !canShare || mutating) return;
    setMutating(true);
    setStatusMessage(null);
    const result = await createShare({
      environmentId,
      input: { threadId, artifactId, version },
    });
    setMutating(false);
    if (result._tag !== "Success") {
      setShareUrls([]);
      setStatusMessage(gt`Could not share the artifact.`);
      return;
    }
    showShareUrls(result.value.urls);
    sharesQuery.refresh();
  };

  const handleShowLink = async () => {
    if (!share || !sharesReady || !canGetUrls || mutating) return;
    setMutating(true);
    setStatusMessage(null);
    const result = await getShareUrls({ environmentId, input: { shareId: share.shareId } });
    setMutating(false);
    if (result._tag !== "Success") {
      setShareUrls([]);
      setStatusMessage(gt`Could not copy the link.`);
      return;
    }
    showShareUrls(result.value.urls);
  };

  const handleCopyUrl = async (url: string) => {
    const copied = await tryCopyTextWithHaptic(url);
    setStatusMessage(copied ? gt`Link copied` : gt`Could not copy the link.`);
  };

  const handleStopSharing = async () => {
    if (!share || !sharesReady || !canRevoke || mutating) return;
    setMutating(true);
    const result = await revokeShare({ environmentId, input: { shareId: share.shareId } });
    setMutating(false);
    if (result._tag === "Success") {
      setShareUrls([]);
      setStatusMessage(gt`Stopped sharing`);
      sharesQuery.refresh();
    } else {
      setStatusMessage(gt`Could not stop sharing.`);
    }
  };

  const handleToggleHidden = async () => {
    if (!head || !canHide) return;
    const nextHidden = head.hiddenAt === null;
    setMutating(true);
    setStatusMessage(null);
    const result = await setArtifactVisibility({
      environmentId,
      input: { threadId, artifactId, hidden: nextHidden },
    });
    setMutating(false);
    if (result._tag === "Success") {
      if (nextHidden) navigation.goBack();
    } else {
      setStatusMessage(gt`Could not update visibility.`);
    }
  };

  const handleFixWithAgent = async () => {
    if (!selected || !activeRuntimeError || mutating) return;
    setMutating(true);
    const ready = await waitForComposerDraftsLoaded().then(
      () => true,
      () => false,
    );
    setMutating(false);
    if (!ready) {
      setStatusMessage(gt`Could not add error to draft.`);
      return;
    }
    const draft = buildArtifactErrorFixDraft({
      environmentId,
      threadId,
      artifactId,
      version: selected.version,
      kind: selected.kind,
      title: selected.title,
      error: activeRuntimeError,
    });
    const draftKey = scopedThreadKey({ environmentId, threadId });
    const { text } = getComposerDraftSnapshot(draftKey);
    const ok = insertComposerDraftContext(
      draftKey,
      {
        text: `${text ? "\n\n" : ""}${formatComposerContextReference(draft.context)}\n${draft.text}`,
        context: { version: 1, records: [draft.context] },
      },
      { text, start: text.length, end: text.length },
    );
    if (ok) returnToThread({ environmentId, threadId });
    else setStatusMessage(gt`Could not add error to draft.`);
  };

  const reachLabel = (reach: ArtifactShareUrl["reach"]) =>
    reach === "connect" ? gt`Anyone` : reach === "tailnet" ? gt`Tailnet` : gt`Local network`;

  const preset = isResponsiveKind ? viewport : "full";
  const viewportWidth = ARTIFACT_VIEWPORT_PRESETS[preset];
  const viewportFrame = computeArtifactViewportFrame(preset, previewSize.width, previewSize.height);
  const closeShare = () => {
    setShowShareSheet(false);
    setStatusMessage(null);
    setShareUrls([]);
  };
  const versionMenu = (value: number, onSelect: (version: number) => void, label: string) => (
    <ArtifactMenu
      label={label}
      text={`v${value} ▾`}
      items={versions.map((entry) => ({
        id: String(entry.version),
        title: [
          `v${entry.version}`,
          entry.version === head?.latest.version ? gt`latest` : null,
          entry.language ?? artifactKindLabel(entry.kind),
          entry.note,
        ]
          .filter(Boolean)
          .join(" · "),
        selected: entry.version === value,
        onPress: () => onSelect(entry.version),
      }))}
    />
  );
  const viewportLabels = {
    full: gt`Full`,
    tablet: `${gt`Tablet`} ${ARTIFACT_VIEWPORT_PRESETS.tablet}px`,
    mobile: `${gt`Mobile`} ${ARTIFACT_VIEWPORT_PRESETS.mobile}px`,
  };
  const actions: MenuAction[] = [];
  if (canShare && sharesQuery.error)
    actions.push({
      id: "retry-share",
      title: [gt`Share`, gt`Retry`].join(" · "),
      onPress: sharesQuery.refresh,
    });
  else if (share && canGetUrls)
    actions.push({
      id: "get-link",
      title: gt`Copy link`,
      disabled: mutating || !sharesReady,
      onPress: () => void handleShowLink(),
    });
  else if (!share && canShare)
    actions.push({
      id: "share",
      title: gt`Share`,
      disabled: mutating || !sharesReady || !selected,
      onPress: () => {
        if (selected) void handleShare(selected.version);
      },
    });
  if (canRestore && resolved?.isPinnedToOlder)
    actions.push({
      id: "restore",
      title: gt`Restore`,
      disabled: mutating,
      onPress: () => void handleRestore(),
    });
  const source = sourceQuery.data;
  if (source)
    actions.push({
      id: "copy",
      title: gt`Copy`,
      onPress: () => {
        void tryCopyTextWithHaptic(source.content).then((copied) =>
          setStatusMessage(copied ? gt`Source copied` : gt`Could not copy`),
        );
      },
    });
  if (canHide)
    actions.push({
      id: "visibility",
      title: head?.hiddenAt === null ? gt`Hide` : gt`Unhide`,
      disabled: mutating,
      onPress: () => void handleToggleHidden(),
    });
  const diffLines = diffQuery.data ? parseUnifiedDiffLines(diffQuery.data.unifiedDiff) : [];

  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={title}
        onClose={() => navigation.goBack()}
        closeAccessibilityLabel={gt`Close artifact`}
      />

      {head && resolved && selected ? (
        <>
          <View className="flex-row flex-wrap items-center gap-1 border-b border-border px-2 py-1">
            {(kind === "code"
              ? (["code", "changes"] as const)
              : (["preview", "code", "changes"] as const)
            ).map((tab) => (
              <Pressable
                key={tab}
                disabled={tab === "changes" && !comparison}
                onPress={() => setSelection((prev) => setArtifactPanelTab(prev, tab))}
                className={`rounded-md px-2 py-2 ${activeTab === tab ? "bg-surface-strong" : "bg-surface-subtle"}`}
              >
                <Text className="text-xs font-medium text-foreground">
                  {tab === "preview" ? gt`Preview` : tab === "code" ? gt`Code` : gt`Changes`}
                </Text>
              </Pressable>
            ))}

            {versionMenu(
              selected.version,
              (version) => selectVersion(version, head.latest.version),
              gt`Version`,
            )}
            {activeTab === "preview" && isResponsiveKind && (
              <ArtifactMenu
                label={gt`Viewport`}
                text={`${viewportWidth ? `${viewportWidth}px` : viewportLabels.full} ▾`}
                items={(["full", "tablet", "mobile"] as const).map((key) => ({
                  id: key,
                  title: viewportLabels[key],
                  selected: viewport === key,
                  onPress: () => setViewport(key),
                }))}
              />
            )}
            {actions.length > 0 && (
              <ArtifactMenu label={gt`More actions`} text="•••" items={actions} />
            )}
          </View>

          {statusMessage && !showShareSheet ? (
            <View className="border-b border-border px-3 py-1.5">
              <Text className="text-xs text-foreground-muted">{statusMessage}</Text>
            </View>
          ) : null}

          {activeTab === "preview" && activeRuntimeError ? (
            <View className="flex-row items-center justify-between gap-2 border-b border-border bg-surface px-3 py-2">
              <Text numberOfLines={2} className="flex-1 text-xs text-danger-foreground">
                {activeRuntimeError.message}
              </Text>
              <Pressable
                disabled={mutating}
                onPress={() => void handleFixWithAgent()}
                className="rounded-md bg-surface-strong px-2 py-2"
              >
                <Text className="text-xs font-medium text-foreground">{gt`Fix with Agent`}</Text>
              </Pressable>
            </View>
          ) : null}

          <View className="flex-1">
            {activeTab === "preview" && isCompiledKind ? (
              documentQuery.error || assembleError ? (
                <View className="gap-2 p-4">
                  <Text className="text-sm text-danger-foreground">
                    {documentQuery.error ?? assembleError}
                  </Text>
                  <Pressable
                    onPress={() => documentQuery.refresh()}
                    className="self-start rounded-md bg-surface-subtle px-3 py-1.5"
                  >
                    <Text className="text-xs text-foreground">{gt`Retry`}</Text>
                  </Pressable>
                </View>
              ) : assembledHtml !== null ? (
                <View
                  className="flex-1 items-center overflow-hidden"
                  onLayout={(event) => {
                    const { width, height } = event.nativeEvent.layout;
                    if (width > 0 && height > 0) setPreviewSize({ width, height });
                  }}
                >
                  <View
                    style={
                      viewportWidth !== null
                        ? {
                            width: viewportFrame.width,
                            height: viewportFrame.height,
                            transform: [{ scale: viewportFrame.scale }],
                            transformOrigin: "top center",
                          }
                        : { flex: 1, width: "100%" }
                    }
                  >
                    <WebView
                      key={documentKey}
                      ref={webViewRef}
                      // A rejected origin opens externally. Route every URL through the local check.
                      originWhitelist={["*"]}
                      setSupportMultipleWindows={false}
                      source={{ html: assembledHtml }}
                      javaScriptEnabled
                      incognito
                      onMessage={(event: WebViewMessageEvent) => {
                        const parsed = parseArtifactWebViewError(event.nativeEvent.data);
                        if (parsed && documentKey) {
                          setRuntimeError((cur) =>
                            cur?.key === documentKey ? cur : { key: documentKey, error: parsed },
                          );
                        }
                      }}
                      onShouldStartLoadWithRequest={(req) =>
                        req.url.split("#", 1)[0] === "about:blank"
                      }
                      onLoadEnd={() => {
                        webViewRef.current?.injectJavaScript(
                          `window.postMessage(${JSON.stringify(htmlRenderThemeMessage(theme))}, "*"); true;`,
                        );
                      }}
                    />
                  </View>
                </View>
              ) : (
                <Text className="p-4 text-sm text-foreground-muted">{gt`Preparing artifact...`}</Text>
              )
            ) : activeTab === "changes" ? (
              <View className="flex-1">
                {comparison && versions.length > 1 ? (
                  <View className="flex-row items-center justify-between gap-2 border-b border-border px-3 py-2">
                    <View className="flex-row items-center gap-2">
                      {versionMenu(
                        comparison.fromVersion,
                        (value) => {
                          setCompareFrom(value);
                          setCompareTo(
                            value === comparison.toVersion
                              ? comparison.fromVersion
                              : comparison.toVersion,
                          );
                        },
                        gt`From version`,
                      )}
                      <Text className="text-xs text-foreground-muted">→</Text>
                      {versionMenu(
                        comparison.toVersion,
                        (value) => {
                          setCompareFrom(
                            value === comparison.fromVersion
                              ? comparison.toVersion
                              : comparison.fromVersion,
                          );
                          setCompareTo(value);
                        },
                        gt`To version`,
                      )}
                    </View>
                    {diffQuery.data ? (
                      <Text className="text-xs text-foreground-muted">
                        {`+${diffQuery.data.additions} −${diffQuery.data.deletions}`}
                      </Text>
                    ) : null}
                  </View>
                ) : null}
                <ScrollView className="flex-1 p-3">
                  {diffQuery.error ? (
                    <Text className="text-sm text-danger-foreground">{diffQuery.error}</Text>
                  ) : diffLines.length > 0 ? (
                    diffLines.map((line) => (
                      <Text
                        key={line.position}
                        selectable
                        className={`font-mono text-xs ${
                          line.kind === "addition"
                            ? "text-adaptive-emerald-600-400"
                            : line.kind === "deletion"
                              ? "text-danger-foreground"
                              : line.kind === "hunk"
                                ? "text-foreground-muted"
                                : "text-foreground"
                        }`}
                      >
                        {line.text || " "}
                      </Text>
                    ))
                  ) : (
                    <Text className="text-xs text-foreground-muted">
                      {diffQuery.isPending
                        ? gt`Loading changes...`
                        : diffQuery.data
                          ? gt`No changes between these versions.`
                          : gt`No earlier version to compare.`}
                    </Text>
                  )}
                </ScrollView>
              </View>
            ) : (
              <ScrollView className="flex-1 p-3">
                {activeTab === "preview" && kind === "markdown" && source ? (
                  <ArtifactMarkdown markdown={source.content} />
                ) : (
                  <Text selectable className="font-mono text-xs text-foreground">
                    {sourceQuery.error ?? sourceQuery.data?.content ?? gt`Loading source...`}
                  </Text>
                )}
              </ScrollView>
            )}
          </View>
          {showShareSheet ? (
            <Sheet
              title={share ? `${gt`Share`} · v${share.version}` : gt`Share`}
              onClose={closeShare}
            >
              <SheetScrollView contentContainerClassName="gap-3 p-4">
                {statusMessage && (
                  <Text className="text-sm text-foreground-muted">{statusMessage}</Text>
                )}
                {shareUrls.map((entry) => (
                  <Pressable
                    key={entry.url}
                    disabled={mutating || !canGetUrls}
                    accessibilityRole="button"
                    onPress={() => void handleCopyUrl(entry.url)}
                    className="flex-row items-center justify-between rounded-md bg-surface-subtle px-3 py-3"
                  >
                    <View className="flex-1 gap-1 pe-2">
                      <Text className="text-sm font-medium text-foreground">
                        {reachLabel(entry.reach)}
                      </Text>
                      <Text numberOfLines={1} className="text-xs text-foreground-muted">
                        {entry.host}
                      </Text>
                    </View>
                    <Text className="text-xs text-foreground-muted">{gt`Copy link`}</Text>
                  </Pressable>
                ))}
                <View className="gap-2">
                  {canShare && share && share.version !== selected.version ? (
                    <Pressable
                      disabled={mutating || !sharesReady}
                      onPress={() => void handleShare(selected.version)}
                      className="rounded-md bg-surface-subtle px-2 py-2"
                    >
                      <Text className="text-xs text-foreground">
                        {gt`Update link to v${selected.version}`}
                      </Text>
                    </Pressable>
                  ) : null}
                  {canRevoke && share ? (
                    <Pressable
                      disabled={mutating || !sharesReady}
                      onPress={() => void handleStopSharing()}
                      className="rounded-md bg-surface-subtle px-2 py-2"
                    >
                      <Text className="text-xs text-foreground">{gt`Stop sharing`}</Text>
                    </Pressable>
                  ) : null}
                </View>
              </SheetScrollView>
            </Sheet>
          ) : null}
        </>
      ) : (
        <View className="gap-3 p-6">
          <Text className="text-sm text-foreground-muted">
            {AsyncResult.isInitial(listResult) || versionsQuery.isPending || olderQuery.isPending
              ? gt`Loading artifact...`
              : gt`Artifact not found.`}
          </Text>
          {head && resolved?.isPinnedToOlder ? (
            <Pressable
              onPress={jumpToLatest}
              className="self-start rounded-md bg-surface-subtle px-3 py-1.5"
            >
              <Text className="text-xs font-medium text-foreground">
                {gt`Go to v${head.latest.version}`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      )}
    </View>
  );
}

interface MenuAction {
  readonly id: string;
  readonly title: string;
  readonly selected?: boolean;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}

function ArtifactMenu({
  label,
  text,
  items,
}: {
  readonly label: string;
  readonly text: string;
  readonly items: readonly MenuAction[];
}) {
  return (
    <Menu
      accessibilityLabel={label}
      actions={items.map((item) => ({
        id: item.id,
        title: item.title,
        state: item.selected ? "on" : "off",
        attributes: { disabled: item.disabled ?? false },
      }))}
      onPressAction={({ nativeEvent }) =>
        items.find((item) => item.id === nativeEvent.event)?.onPress()
      }
    >
      <View className="px-1 py-2">
        <Text className="text-xs font-medium text-foreground">{text}</Text>
      </View>
    </Menu>
  );
}

function ArtifactMarkdown({ markdown }: { readonly markdown: string }) {
  const { nativeTextStyle } = useMarkdownPreviewStyles();
  return (
    <MobileEnrichedMarkdownText
      markdown={markdown}
      textStyle={nativeTextStyle}
      onLinkPress={() => {}}
    />
  );
}
