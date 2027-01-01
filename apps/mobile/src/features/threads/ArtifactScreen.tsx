import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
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
import * as Clipboard from "expo-clipboard";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { artifactEnvironment } from "../../state/artifacts";
import { useEnvironmentQuery } from "../../state/query";
import { environmentSession } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { insertComposerDraftContext } from "../../state/use-composer-drafts";
import { useHtmlRenderTheme } from "./HtmlRenderWebView";

type ArtifactScreenProps = StaticScreenProps<{
  readonly environmentId: string;
  readonly threadId: string;
  readonly artifactId: string;
  readonly title?: string;
  /** Opens pinned to this version. A link gives it as text. */
  readonly version?: number | string;
}>;

const VIEWPORT_KEYS: ReadonlyArray<ArtifactViewport> = ["full", "tablet", "mobile"];

export function ArtifactScreen({ route }: ArtifactScreenProps) {
  const gt = useGT();
  const navigation = useNavigation();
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
  const share = findArtifactShare(sharesQuery.data?.shares ?? [], threadId, artifactId);

  const [selection, setSelection] = useState<ArtifactViewSelection | undefined>(() =>
    pinnedArtifactSelection(Number(route.params.version) || undefined),
  );
  const [viewport, setViewport] = useState<ArtifactViewport>("full");
  const [showVersions, setShowVersions] = useState(false);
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
  const [shareUrls, setShareUrls] = useState<ReadonlyArray<ArtifactShareUrl>>([]);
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
  const versions = versionsQuery.data?.versions ?? [];
  const selected =
    head && activeVersion !== undefined
      ? resolveSelectedArtifactVersion(head, versions, activeVersion)
      : null;

  const kind = selected?.kind ?? head?.latest.kind;
  const title = selected?.title ?? head?.latest.title ?? route.params.title ?? gt`Artifact`;
  const isCompiledKind = kind !== undefined && artifactHasCompiledDocument(kind);
  const isResponsiveKind = kind === "react" || kind === "html";
  const rawTab: ArtifactPanelTab = resolved?.activeTab ?? "preview";
  const activeTab: ArtifactPanelTab = rawTab === "preview" && kind === "code" ? "code" : rawTab;

  const prevVersion =
    activeVersion !== undefined ? previousArtifactVersion(versions, activeVersion) : null;
  const comparison =
    activeVersion !== undefined
      ? resolveArtifactComparisonRange(versions, activeVersion, compareFrom, compareTo)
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
      ? artifactWebViewHtml(assembled.html)
      : null;
  const assembleError =
    documentKey !== null && assembled?.key === documentKey && assembled.status === "error"
      ? assembled.error
      : null;
  const activeRuntimeError =
    documentKey !== null && runtimeError?.key === documentKey ? runtimeError.error : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches immutable host-origin vendor chunks and assembles sandboxed WebView HTML
  useEffect(() => {
    if (!documentData || !documentKey) return;
    let cancelled = false;
    void loadAssembledArtifactDocument(documentData, httpBaseUrl).then((state) => {
      if (!cancelled) setAssembled({ key: documentKey, ...state });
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
      setSelection((prev) => jumpToLatestArtifactVersion(prev));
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
    if (!share) return;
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
    await Clipboard.setStringAsync(url);
    setStatusMessage(gt`Link copied`);
  };

  const handleStopSharing = async () => {
    if (!share) return;
    setMutating(true);
    const result = await revokeShare({ environmentId, input: { shareId: share.shareId } });
    setMutating(false);
    if (result._tag === "Success") {
      setShareUrls([]);
      setShowShareSheet(false);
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

  const handleFixWithAgent = () => {
    if (!selected || !activeRuntimeError) return;
    const draft = buildArtifactErrorFixDraft({
      environmentId,
      threadId,
      artifactId,
      version: selected.version,
      kind: selected.kind,
      title: selected.title,
      error: activeRuntimeError,
    });
    const ref = formatComposerContextReference({
      kind: draft.context.kind,
      contextId: draft.context.contextId,
      label: draft.context.label,
    });
    const ok = insertComposerDraftContext(scopedThreadKey({ environmentId, threadId }), {
      text: `${ref}\n${draft.text}`,
      context: { version: 1, records: [draft.context] },
    });
    if (ok) {
      navigation.dispatch(
        StackActions.push("Thread", {
          environmentId: String(environmentId),
          threadId: String(threadId),
        }),
      );
    } else {
      setStatusMessage(gt`Could not add error to draft.`);
    }
  };

  const reachLabel = (reach: ArtifactShareUrl["reach"]) =>
    reach === "connect" ? gt`Anyone` : reach === "tailnet" ? gt`Tailnet` : gt`Local network`;

  const viewportWidth = ARTIFACT_VIEWPORT_PRESETS[viewport];
  const viewportFrame = computeArtifactViewportFrame(
    viewport,
    previewSize.width,
    previewSize.height,
  );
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
          <View className="flex-row flex-wrap items-center gap-2 border-b border-border px-3 py-2">
            {(kind === "code"
              ? (["code", "changes"] as const)
              : (["preview", "code", "changes"] as const)
            ).map((tab) => (
              <Pressable
                key={tab}
                disabled={tab === "changes" && prevVersion === null}
                onPress={() => setSelection((prev) => setArtifactPanelTab(prev, tab))}
                className={`rounded-md px-2.5 py-1.5 ${activeTab === tab ? "bg-surface-strong" : "bg-surface-subtle"}`}
              >
                <Text className="text-xs font-medium text-foreground">
                  {tab === "preview" ? gt`Preview` : tab === "code" ? gt`Code` : gt`Changes`}
                </Text>
              </Pressable>
            ))}

            <Pressable
              onPress={() => setShowVersions((prev) => !prev)}
              className="rounded-md bg-surface-subtle px-2.5 py-1.5"
            >
              <Text className="text-xs font-medium text-foreground">{`v${selected.version} ▾`}</Text>
            </Pressable>

            {resolved.newerVersionAvailable !== null ? (
              <Pressable
                onPress={jumpToLatest}
                className="rounded-md bg-surface-subtle px-2.5 py-1.5"
              >
                <Text className="text-xs font-medium text-foreground">
                  {gt`Go to v${resolved.newerVersionAvailable}`}
                </Text>
              </Pressable>
            ) : null}

            {activeTab === "preview" && isResponsiveKind ? (
              <Pressable
                onPress={() => {
                  const idx = VIEWPORT_KEYS.indexOf(viewport);
                  setViewport(VIEWPORT_KEYS[(idx + 1) % VIEWPORT_KEYS.length] ?? "full");
                }}
                className="rounded-md bg-surface-subtle px-2.5 py-1.5"
              >
                <Text className="text-xs text-foreground">
                  {viewport === "full" ? gt`Full` : viewport === "tablet" ? "768px" : "390px"}
                </Text>
              </Pressable>
            ) : null}

            {share ? (
              <Pressable
                disabled={mutating}
                onPress={() => void handleShowLink()}
                className="rounded-md bg-surface-subtle px-2.5 py-1.5"
              >
                <Text className="text-xs text-foreground">{gt`Copy link`}</Text>
              </Pressable>
            ) : canShare ? (
              <Pressable
                disabled={mutating || !sharesQuery.isSuccess}
                onPress={() => void handleShare(selected.version)}
                className="rounded-md bg-surface-subtle px-2.5 py-1.5"
              >
                <Text className="text-xs text-foreground">{gt`Share`}</Text>
              </Pressable>
            ) : null}

            {canRestore && resolved.isPinnedToOlder ? (
              <Pressable
                disabled={mutating}
                onPress={() => void handleRestore()}
                className="rounded-md bg-surface-subtle px-2.5 py-1.5"
              >
                <Text className="text-xs text-foreground">{gt`Restore`}</Text>
              </Pressable>
            ) : null}

            {sourceQuery.data ? (
              <Pressable
                onPress={() => {
                  void Clipboard.setStringAsync(sourceQuery.data!.content);
                  setStatusMessage(gt`Source copied`);
                }}
                className="rounded-md bg-surface-subtle px-2.5 py-1.5"
              >
                <Text className="text-xs text-foreground">{gt`Copy`}</Text>
              </Pressable>
            ) : null}

            {canHide ? (
              <Pressable
                disabled={mutating}
                onPress={() => void handleToggleHidden()}
                className="rounded-md bg-surface-subtle px-2.5 py-1.5"
              >
                <Text className="text-xs text-foreground">
                  {head.hiddenAt === null ? gt`Hide` : gt`Unhide`}
                </Text>
              </Pressable>
            ) : null}
          </View>

          {showVersions && versions.length > 0 ? (
            <View className="gap-1 border-b border-border bg-surface px-3 py-2">
              {versions.map((entry) => (
                <Pressable
                  key={entry.version}
                  onPress={() => {
                    selectVersion(entry.version, head.latest.version);
                    setShowVersions(false);
                  }}
                  className={`flex-row items-center justify-between rounded-md px-2 py-2 ${entry.version === selected.version ? "bg-surface-strong" : ""}`}
                >
                  <Text numberOfLines={1} className="flex-1 text-xs text-foreground">
                    {entry.note
                      ? `v${entry.version} · ${entry.note}`
                      : `v${entry.version} · ${artifactKindLabel(entry.kind)}`}
                  </Text>
                  {entry.version === head.latest.version ? (
                    <Text className="text-xs text-foreground-muted">{gt`latest`}</Text>
                  ) : null}
                </Pressable>
              ))}
            </View>
          ) : null}

          {showShareSheet ? (
            <View className="gap-2 border-b border-border bg-surface px-3 py-2">
              {shareUrls.map((entry) => (
                <Pressable
                  key={entry.url}
                  accessibilityRole="button"
                  onPress={() => void handleCopyUrl(entry.url)}
                  className="flex-row items-center justify-between rounded-md bg-surface-subtle px-2.5 py-2"
                >
                  <Text className="text-xs font-medium text-foreground">
                    {reachLabel(entry.reach)}
                  </Text>
                  <Text className="text-xs text-foreground-muted">{gt`Copy link`}</Text>
                </Pressable>
              ))}
              <View className="flex-row gap-2">
                {canShare && share && share.version !== selected.version ? (
                  <Pressable
                    disabled={mutating}
                    onPress={() => void handleShare(selected.version)}
                    className="rounded-md bg-surface-subtle px-2.5 py-1.5"
                  >
                    <Text className="text-xs text-foreground">
                      {gt`Update link to v${selected.version}`}
                    </Text>
                  </Pressable>
                ) : null}
                {canRevoke && share ? (
                  <Pressable
                    disabled={mutating}
                    onPress={() => void handleStopSharing()}
                    className="rounded-md bg-surface-subtle px-2.5 py-1.5"
                  >
                    <Text className="text-xs text-foreground">{gt`Stop sharing`}</Text>
                  </Pressable>
                ) : null}
                <Pressable
                  onPress={() => setShowShareSheet(false)}
                  className="rounded-md bg-surface-subtle px-2.5 py-1.5"
                >
                  <Text className="text-xs text-foreground-muted">{gt`Close`}</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          {statusMessage ? (
            <View className="border-b border-border px-3 py-1.5">
              <Text className="text-xs text-foreground-muted">{statusMessage}</Text>
            </View>
          ) : null}

          {activeTab === "preview" && activeRuntimeError ? (
            <View className="flex-row items-center justify-between gap-2 border-b border-border bg-surface px-3 py-2">
              <Text numberOfLines={2} className="flex-1 text-xs text-danger">
                {activeRuntimeError.message}
              </Text>
              <Pressable
                onPress={handleFixWithAgent}
                className="rounded-md bg-surface-strong px-2.5 py-1.5"
              >
                <Text className="text-xs font-medium text-foreground">{gt`Fix with Agent`}</Text>
              </Pressable>
            </View>
          ) : null}

          <View className="flex-1">
            {activeTab === "preview" && isCompiledKind ? (
              documentQuery.error || assembleError ? (
                <View className="gap-2 p-4">
                  <Text className="text-sm text-danger">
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
                      ref={webViewRef}
                      originWhitelist={["about:*", "data:*"]}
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
                        req.url === "about:blank" || req.url.startsWith("data:")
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
                      <Pressable
                        onPress={() => {
                          const candidates = versions.filter(
                            (v) => v.version !== comparison.toVersion,
                          );
                          const idx = candidates.findIndex(
                            (v) => v.version === comparison.fromVersion,
                          );
                          const next = candidates[(idx + 1) % candidates.length];
                          if (next) setCompareFrom(next.version);
                        }}
                        className="rounded-md bg-surface-subtle px-2 py-1"
                      >
                        <Text className="text-xs text-foreground">{`v${comparison.fromVersion} ▾`}</Text>
                      </Pressable>
                      <Text className="text-xs text-foreground-muted">→</Text>
                      <Pressable
                        onPress={() => {
                          const candidates = versions.filter(
                            (v) => v.version !== comparison.fromVersion,
                          );
                          const idx = candidates.findIndex(
                            (v) => v.version === comparison.toVersion,
                          );
                          const next = candidates[(idx + 1) % candidates.length];
                          if (next) setCompareTo(next.version);
                        }}
                        className="rounded-md bg-surface-subtle px-2 py-1"
                      >
                        <Text className="text-xs text-foreground">{`v${comparison.toVersion} ▾`}</Text>
                      </Pressable>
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
                    <Text className="text-sm text-danger">{diffQuery.error}</Text>
                  ) : diffLines.length > 0 ? (
                    diffLines.map((line) => (
                      <Text
                        key={line.position}
                        selectable
                        className={`font-mono text-xs ${
                          line.kind === "addition"
                            ? "text-success"
                            : line.kind === "deletion"
                              ? "text-danger"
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
                <Text selectable className="font-mono text-xs text-foreground">
                  {sourceQuery.error ?? sourceQuery.data?.content ?? gt`Loading source...`}
                </Text>
              </ScrollView>
            )}
          </View>
        </>
      ) : (
        <View className="gap-3 p-6">
          <Text className="text-sm text-foreground-muted">
            {AsyncResult.isInitial(listResult) || versionsQuery.isPending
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
