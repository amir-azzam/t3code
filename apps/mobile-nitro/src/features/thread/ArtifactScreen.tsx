import { useAtomValue } from "@effect/atom-react";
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
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ArtifactShareUrl } from "@t3tools/contracts/artifactShare";
import { ArtifactId } from "@t3tools/contracts/baseSchemas";
import {
  ARTIFACT_VIEWPORT_PRESETS,
  computeArtifactViewportFrame,
  artifactHasCompiledDocument,
  parseUnifiedDiffLines,
  type ArtifactRuntimeError,
  type ArtifactViewport,
} from "@t3tools/shared/artifact";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { htmlRenderThemeMessage } from "@t3tools/shared/htmlRender";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Option from "effect/Option";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { ScrollView, Text, View } from "nitro-ui-renderer";
import { useEffect, useMemo, useRef, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { copyText } from "../../platform/native.ts";
import type { DetailRoutes } from "../../routes.ts";
import { artifactEnvironment } from "../../state/artifacts.ts";
import {
  addComposerDraftRecord,
  readComposerDraft,
  waitForComposerDraftsLoaded,
} from "../../state/composerDrafts.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession } from "../../state/server.ts";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { type PostToPage, WebView } from "../../ui/WebView.tsx";
import { useAppearanceTypography } from "../../ui/fonts.ts";
import { useTheme } from "../../ui/theme.ts";
import { Markdown } from "../markdown/Markdown.tsx";
import { queueComposerDraft } from "./Composer.tsx";
import { useScreenSize } from "./embedWidth.ts";
import { useHtmlRenderTheme } from "./htmlRenderTheme.ts";

const EMPTY_RESULT_ATOM = Atom.make(AsyncResult.initial<never, never>(false));

export function ArtifactScreen() {
  const m = useMessages();
  const colors = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const params = useRoute().params as DetailRoutes["Artifact"];
  const artifactId = ArtifactId.make(params.artifactId);
  const threadRef = { environmentId: params.environmentId, threadId: params.threadId };
  const theme = useHtmlRenderTheme();
  const { width: screenWidth } = useScreenSize();
  const { monoFont } = useAppearanceTypography();
  const mono = monoFont ? { font: monoFont } : {};
  const post = useRef<PostToPage | null>(null);

  const connection = useAtomValue(
    environmentSession.preparedConnectionValueAtom(params.environmentId),
  );
  const httpBaseUrl = Option.isSome(connection)
    ? connection.value.httpBaseUrl.replace(/\/$/, "")
    : "";

  const [selection, setSelection] = useState<ArtifactViewSelection | undefined>(() =>
    pinnedArtifactSelection(params.version),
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

  const canRestore = useAtomValue(artifactEnvironment.restore.permissionAtom(params.environmentId));
  const canHide = useAtomValue(
    artifactEnvironment.setVisibility.permissionAtom(params.environmentId),
  );
  const canShare = useAtomValue(
    artifactEnvironment.createShare.permissionAtom(params.environmentId),
  );
  const canRevoke = useAtomValue(
    artifactEnvironment.revokeShare.permissionAtom(params.environmentId),
  );

  const canGetUrls = useAtomValue(
    artifactEnvironment.getShareUrls.permissionAtom(params.environmentId),
  );
  const sharesAtom = artifactEnvironment.listSharesQuery({
    environmentId: params.environmentId,
    input: {},
  });
  const sharesResult = useAtomValue(sharesAtom);
  const sharesReady = AsyncResult.isSuccess(sharesResult) && !sharesResult.waiting;
  const share = AsyncResult.isSuccess(sharesResult)
    ? findArtifactShare(sharesResult.value.shares, params.threadId, artifactId)
    : null;

  const listResult = useAtomValue(
    artifactEnvironment.subscribeList({
      environmentId: params.environmentId,
      input: { threadId: params.threadId, includeHidden: true },
    }),
  );
  const head = AsyncResult.isSuccess(listResult)
    ? (listResult.value.artifacts.find((entry) => entry.id === artifactId) ?? null)
    : null;
  const resolved = head ? resolveArtifactView(head, selection) : null;
  const activeVersion = resolved?.selectedVersion;

  const versionsResult = useAtomValue(
    artifactEnvironment.versionsQuery({
      environmentId: params.environmentId,
      input: { threadId: params.threadId, artifactId, limit: 200 },
    }),
  );
  const recent = AsyncResult.isSuccess(versionsResult) ? versionsResult.value : null;
  const olderResult = useAtomValue(
    recent?.hasMore && activeVersion && activeVersion <= (recent.versions.at(-1)?.version ?? 0)
      ? artifactEnvironment.versionsQuery({
          environmentId: params.environmentId,
          input: {
            threadId: params.threadId,
            artifactId,
            limit: 200,
            beforeVersion: activeVersion + 1,
          },
        })
      : EMPTY_RESULT_ATOM,
  );
  const older = AsyncResult.isSuccess(olderResult) ? olderResult.value : null;
  const versions =
    older && activeVersion && recent
      ? [...recent.versions.filter((entry) => entry.version > activeVersion), ...older.versions]
      : (recent?.versions ?? []);
  const selected =
    head && activeVersion !== undefined
      ? resolveSelectedArtifactVersion(head, versions, activeVersion)
      : null;

  const kind = selected?.kind;
  const title = selected?.title;
  useEffect(() => {
    if (title && title !== params.title) navigation.setParams({ title });
  }, [navigation, title, params.title]);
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

  const sourceAtom =
    selected !== null && (activeTab === "code" || (activeTab === "preview" && !isCompiledKind))
      ? artifactEnvironment.readSourceQuery({
          environmentId: params.environmentId,
          input: { threadId: params.threadId, artifactId, version: selected.version },
        })
      : EMPTY_RESULT_ATOM;
  const sourceResult = useAtomValue(sourceAtom);
  const sourceData = AsyncResult.isSuccess(sourceResult) ? sourceResult.value : null;

  const documentAtom =
    selected !== null && activeTab === "preview" && isCompiledKind
      ? artifactEnvironment.readDocumentQuery({
          environmentId: params.environmentId,
          input: { threadId: params.threadId, artifactId, version: selected.version },
        })
      : EMPTY_RESULT_ATOM;
  const documentResult = useAtomValue(documentAtom);
  const documentData = AsyncResult.isSuccess(documentResult) ? documentResult.value : null;

  const diffAtom =
    activeTab === "changes" && comparison !== null
      ? artifactEnvironment.diffQuery({
          environmentId: params.environmentId,
          input: {
            threadId: params.threadId,
            artifactId,
            fromVersion: comparison.fromVersion,
            toVersion: comparison.toVersion,
          },
        })
      : EMPTY_RESULT_ATOM;
  const diffResult = useAtomValue(diffAtom);
  const diffData = AsyncResult.isSuccess(diffResult) ? diffResult.value : null;

  const diffLines = useMemo(
    () => (diffData ? parseUnifiedDiffLines(diffData.unifiedDiff) : []),
    [diffData],
  );

  const documentKey = documentData
    ? `${params.environmentId}:${params.threadId}:${documentData.artifactId}:${documentData.version}`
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

  useEffect(() => {
    post.current?.(htmlRenderThemeMessage(theme));
  }, [theme]);

  const handleRestore = async () => {
    if (!head || !selected || selected.version === head.latest.version || !canRestore) return;
    setMutating(true);
    setStatusMessage(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      artifactEnvironment.restore,
      {
        environmentId: params.environmentId,
        input: { threadId: params.threadId, artifactId, version: selected.version },
      },
      { reportFailure: false },
    );
    setMutating(false);
    if (result._tag === "Success") {
      jumpToLatest();
      setStatusMessage(m(msg("Restored version")));
    } else {
      setStatusMessage(m(msg("Could not restore the artifact.")));
    }
  };

  const showShareUrls = (urls: ReadonlyArray<ArtifactShareUrl>) => {
    const reachable = reachableArtifactShareUrls(urls);
    setShareUrls(reachable);
    setShowShareSheet(true);
    setStatusMessage(
      reachable.length > 0
        ? m(msg("Tap a link to copy it."))
        : m(msg("No other device can open this link. Set up remote access first.")),
    );
  };

  const handleShare = async (version: number) => {
    if (!sharesReady || !canShare || mutating) return;
    setMutating(true);
    setStatusMessage(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      artifactEnvironment.createShare,
      {
        environmentId: params.environmentId,
        input: { threadId: params.threadId, artifactId, version },
      },
      { reportFailure: false },
    );
    setMutating(false);
    if (result._tag !== "Success") {
      setShareUrls([]);
      setStatusMessage(m(msg("Could not share the artifact.")));
      return;
    }
    showShareUrls(result.value.urls);
    appAtomRegistry.refresh(sharesAtom);
  };

  const handleShowLink = async () => {
    if (!share || !sharesReady || !canGetUrls || mutating) return;
    setMutating(true);
    setStatusMessage(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      artifactEnvironment.getShareUrls,
      { environmentId: params.environmentId, input: { shareId: share.shareId } },
      { reportFailure: false },
    );
    setMutating(false);
    if (result._tag !== "Success") {
      setShareUrls([]);
      setStatusMessage(m(msg("Could not copy the link.")));
      return;
    }
    showShareUrls(result.value.urls);
  };

  const handleCopyUrl = (url: string) => {
    copyText(url);
    setStatusMessage(m(msg("Link copied")));
  };

  const handleStopSharing = async () => {
    if (!share || !sharesReady || !canRevoke || mutating) return;
    setMutating(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      artifactEnvironment.revokeShare,
      { environmentId: params.environmentId, input: { shareId: share.shareId } },
      { reportFailure: false },
    );
    setMutating(false);
    if (result._tag === "Success") {
      setShareUrls([]);
      setStatusMessage(m(msg("Stopped sharing")));
      appAtomRegistry.refresh(sharesAtom);
    } else {
      setStatusMessage(m(msg("Could not stop sharing.")));
    }
  };

  const handleToggleHidden = async () => {
    if (!head || !canHide) return;
    const nextHidden = head.hiddenAt === null;
    setMutating(true);
    setStatusMessage(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      artifactEnvironment.setVisibility,
      {
        environmentId: params.environmentId,
        input: { threadId: params.threadId, artifactId, hidden: nextHidden },
      },
      { reportFailure: false },
    );
    setMutating(false);
    if (result._tag === "Success") {
      if (nextHidden) navigation.goBack();
    } else {
      setStatusMessage(m(msg("Could not update visibility.")));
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
      setStatusMessage(m(msg("Could not add error to draft.")));
      return;
    }
    const draft = buildArtifactErrorFixDraft({
      environmentId: params.environmentId,
      threadId: params.threadId,
      artifactId,
      version: selected.version,
      kind: selected.kind,
      title: selected.title,
      error: activeRuntimeError,
    });
    const draftKey = scopedThreadKey(threadRef);
    const ok = addComposerDraftRecord(draftKey, draft.context);
    if (!ok) {
      setStatusMessage(m(msg("Could not add error to draft.")));
      return;
    }
    const ref = formatComposerContextReference(draft.context);
    const existing = readComposerDraft(draftKey).text;
    const next = [existing, `${ref}\n${draft.text}`].filter(Boolean).join("\n\n");
    queueComposerDraft(threadRef, next, "append");
    openAppLink({ kind: "thread", ...threadRef });
  };

  const reachLabel = (reach: ArtifactShareUrl["reach"]) =>
    reach === "connect"
      ? m(msg("Anyone"))
      : reach === "tailnet"
        ? m(msg("Tailnet"))
        : m(msg("Local network"));

  if (!head || !resolved || !selected) {
    const loading =
      AsyncResult.isInitial(listResult) ||
      AsyncResult.isInitial(versionsResult) ||
      olderResult.waiting;
    return (
      <View
        layout={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 12 }}
        style={{ background: colors.screen }}
      >
        <Text color={colors.muted}>
          {loading ? m(msg("Loading artifact...")) : m(msg("Artifact not found."))}
        </Text>
        {head && resolved?.isPinnedToOlder ? (
          <Pressable onPress={jumpToLatest}>
            <Text color={colors.primaryText} fontSize={13}>
              {m(msg`Go to v${{ version: head.latest.version }}`)}
            </Text>
          </Pressable>
        ) : null}
      </View>
    );
  }

  const preset = isResponsiveKind ? viewport : "full";
  const viewportWidth = ARTIFACT_VIEWPORT_PRESETS[preset];
  // A percentage height follows the space left below the toolbar and error bar.
  const frame = computeArtifactViewportFrame(preset, screenWidth, 100);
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
          entry.version === head?.latest.version ? m(msg("latest")) : null,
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
    full: m(msg("Full")),
    tablet: `${m(msg("Tablet"))} ${ARTIFACT_VIEWPORT_PRESETS.tablet}px`,
    mobile: `${m(msg("Mobile"))} ${ARTIFACT_VIEWPORT_PRESETS.mobile}px`,
  };
  const actions: MenuAction[] = [];
  if (canShare && AsyncResult.isFailure(sharesResult))
    actions.push({
      id: "retry-share",
      title: [m(msg("Share")), m(msg("Retry"))].join(" · "),
      onPress: () => appAtomRegistry.refresh(sharesAtom),
    });
  else if (share && canGetUrls)
    actions.push({
      id: "get-link",
      title: m(msg("Copy link")),
      disabled: mutating || !sharesReady,
      onPress: () => void handleShowLink(),
    });
  else if (!share && canShare)
    actions.push({
      id: "share",
      title: m(msg("Share")),
      disabled: mutating || !sharesReady || !selected,
      onPress: () => {
        if (selected) void handleShare(selected.version);
      },
    });
  if (canRestore && resolved?.isPinnedToOlder)
    actions.push({
      id: "restore",
      title: m(msg("Restore")),
      disabled: mutating,
      onPress: () => void handleRestore(),
    });
  if (sourceData)
    actions.push({
      id: "copy",
      title: m(msg("Copy")),
      onPress: () => {
        copyText(sourceData.content);
        setStatusMessage(m(msg("Source copied")));
      },
    });
  if (canHide)
    actions.push({
      id: "visibility",
      title: head?.hiddenAt === null ? m(msg("Hide")) : m(msg("Unhide")),
      disabled: mutating,
      onPress: () => void handleToggleHidden(),
    });

  return (
    <View layout={{ flex: 1 }} style={{ background: colors.screen }}>
      <View
        layout={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 8,
          paddingLeft: 12,
          paddingRight: 12,
          paddingTop: 8,
          paddingBottom: 8,
        }}
      >
        {(kind === "code"
          ? (["code", "changes"] as const)
          : (["preview", "code", "changes"] as const)
        ).map((tab) => (
          <Pressable
            key={tab}
            layout={{ paddingVertical: 8 }}
            disabled={tab === "changes" && !comparison}
            onPress={() => setSelection((prev) => setArtifactPanelTab(prev, tab))}
          >
            <Text color={activeTab === tab ? colors.primaryText : colors.muted} fontSize={13}>
              {tab === "preview"
                ? m(msg("Preview"))
                : tab === "code"
                  ? m(msg("Code"))
                  : m(msg("Changes"))}
            </Text>
          </Pressable>
        ))}

        {versionMenu(
          selected.version,
          (version) => selectVersion(version, head.latest.version),
          m(msg("Version")),
        )}
        {activeTab === "preview" && isResponsiveKind && (
          <ArtifactMenu
            label={m(msg("Viewport"))}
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
          <ArtifactMenu label={m(msg("More actions"))} text="•••" items={actions} />
        )}
      </View>
      <View layout={{ height: 1 }} style={{ background: colors.border }} />
      {statusMessage && !showShareSheet ? (
        <View layout={{ paddingHorizontal: 12, paddingVertical: 6 }}>
          <Text color={colors.muted} fontSize={12}>
            {statusMessage}
          </Text>
        </View>
      ) : null}

      {activeTab === "preview" && activeRuntimeError ? (
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            padding: 12,
            gap: 8,
          }}
          style={{ background: colors.cardAlt }}
        >
          <Text color={colors.danger} fontSize={12} layout={{ flex: 1 }} numberOfLines={2}>
            {activeRuntimeError.message}
          </Text>
          <Pressable disabled={mutating} onPress={() => void handleFixWithAgent()}>
            <Text color={colors.primaryText} fontSize={12}>
              {m(msg("Fix with Agent"))}
            </Text>
          </Pressable>
        </View>
      ) : null}

      <View layout={{ flex: 1 }}>
        {activeTab === "preview" && isCompiledKind ? (
          AsyncResult.isFailure(documentResult) || assembleError ? (
            <View layout={{ padding: 16 }}>
              <Text color={colors.danger}>
                {assembleError ?? m(msg("Could not load preview."))}
              </Text>
            </View>
          ) : assembledHtml !== null ? (
            <View
              layout={{
                flex: 1,
                alignItems: "center",
                justifyContent: "center",
                overflow: "hidden",
              }}
            >
              <WebView
                key={documentKey}
                layout={
                  viewportWidth !== null
                    ? { width: frame.width, height: `${frame.height}%`, flexShrink: 0 }
                    : { width: "100%", height: "100%" }
                }
                style={{ scale: frame.scale }}
                onLoadEnd={() => post.current?.(htmlRenderThemeMessage(theme))}
                source={{ html: assembledHtml }}
                allowedURLs={["about:blank"]}
                ephemeral
                javaScriptEnabled
                onMessage={(data) => {
                  const parsed = parseArtifactWebViewError(data);
                  if (parsed && documentKey) {
                    setRuntimeError((cur) =>
                      cur?.key === documentKey ? cur : { key: documentKey, error: parsed },
                    );
                  }
                }}
                onAttach={(send) => {
                  post.current = send;
                  return () => {
                    if (post.current === send) post.current = null;
                  };
                }}
              />
            </View>
          ) : (
            <View layout={{ padding: 16 }}>
              <Text color={colors.muted}>{m(msg("Preparing artifact..."))}</Text>
            </View>
          )
        ) : activeTab === "changes" ? (
          <View layout={{ flex: 1 }}>
            {comparison && versions.length > 1 ? (
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 12,
                  paddingVertical: 8,
                }}
              >
                <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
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
                    m(msg("From version")),
                  )}
                  <Text color={colors.muted} fontSize={12}>
                    →
                  </Text>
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
                    m(msg("To version")),
                  )}
                </View>
                {diffData ? (
                  <Text color={colors.muted} fontSize={12}>
                    {`+${diffData.additions} −${diffData.deletions}`}
                  </Text>
                ) : null}
              </View>
            ) : null}
            <ScrollView layout={{ flex: 1 }}>
              <View layout={{ padding: 12, gap: 2 }}>
                {diffLines.length > 0 ? (
                  diffLines.map((line) => (
                    <Text
                      key={line.position}
                      {...mono}
                      lineHeight={18}
                      color={
                        line.kind === "addition"
                          ? colors.done
                          : line.kind === "deletion"
                            ? colors.danger
                            : line.kind === "hunk"
                              ? colors.muted
                              : colors.foreground
                      }
                      fontSize={12}
                    >
                      {line.text || " "}
                    </Text>
                  ))
                ) : AsyncResult.isFailure(diffResult) ? (
                  <Text color={colors.danger} fontSize={12}>
                    {m(msg("Could not load changes."))}
                  </Text>
                ) : diffResult.waiting ? (
                  <Text color={colors.muted} fontSize={12}>
                    {m(msg("Loading changes..."))}
                  </Text>
                ) : diffData ? (
                  <Text color={colors.muted} fontSize={12}>
                    {m(msg("No changes between these versions."))}
                  </Text>
                ) : (
                  <Text color={colors.muted} fontSize={12}>
                    {m(msg("No earlier version to compare."))}
                  </Text>
                )}
              </View>
            </ScrollView>
          </View>
        ) : (
          <ScrollView layout={{ flex: 1 }}>
            <View layout={{ padding: 12 }}>
              {activeTab === "preview" && kind === "markdown" && sourceData ? (
                <Markdown text={sourceData.content} onLinkPress={() => {}} />
              ) : (
                <Text
                  {...mono}
                  color={AsyncResult.isFailure(sourceResult) ? colors.danger : colors.foreground}
                  fontSize={12}
                >
                  {AsyncResult.isFailure(sourceResult)
                    ? m(msg("Could not load source."))
                    : (sourceData?.content ?? m(msg("Loading source...")))}
                </Text>
              )}
            </View>
          </ScrollView>
        )}
      </View>
      {showShareSheet ? (
        <View
          layout={{
            position: "absolute",
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
            padding: 16,
            justifyContent: "center",
            alignItems: "center",
          }}
        >
          <Pressable
            layout={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}
            style={{ background: "#00000055" }}
            onPress={closeShare}
          />
          <ScrollView
            layout={{ width: "100%", maxWidth: 440, maxHeight: "80%", flex: 0, flexShrink: 1 }}
            style={{ background: colors.cardAlt, cornerRadius: 16 }}
          >
            <View layout={{ padding: 16, gap: 12 }}>
              <Text color={colors.foreground} fontSize={16} fontWeight="semibold">
                {share ? `${m(msg("Share"))} · v${share.version}` : m(msg("Share"))}
              </Text>
              {statusMessage && (
                <Text color={colors.muted} fontSize={13}>
                  {statusMessage}
                </Text>
              )}
              {shareUrls.map((entry) => (
                <Pressable
                  layout={{ paddingVertical: 8 }}
                  key={entry.url}
                  disabled={mutating || !canGetUrls}
                  onPress={() => handleCopyUrl(entry.url)}
                >
                  <Text color={colors.primaryText} fontSize={13}>
                    {`${reachLabel(entry.reach)} · ${m(msg("Copy link"))}`}
                  </Text>
                  <Text color={colors.muted} fontSize={12} numberOfLines={1}>
                    {entry.host}
                  </Text>
                </Pressable>
              ))}
              <View layout={{ gap: 16 }}>
                {canShare && share && share.version !== selected.version ? (
                  <Pressable
                    disabled={mutating || !sharesReady}
                    onPress={() => void handleShare(selected.version)}
                  >
                    <Text color={colors.primaryText} fontSize={12}>
                      {m(msg`Update link to v${{ version: selected.version }}`)}
                    </Text>
                  </Pressable>
                ) : null}
                {canRevoke && share ? (
                  <Pressable
                    disabled={mutating || !sharesReady}
                    onPress={() => void handleStopSharing()}
                  >
                    <Text color={colors.muted} fontSize={12}>
                      {m(msg("Stop sharing"))}
                    </Text>
                  </Pressable>
                ) : null}
                <Pressable onPress={closeShare}>
                  <Text color={colors.muted} fontSize={12}>
                    {m(msg("Close"))}
                  </Text>
                </Pressable>
              </View>
            </View>
          </ScrollView>
        </View>
      ) : null}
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
  const colors = useTheme();
  return (
    <View layout={{ paddingVertical: 8, paddingHorizontal: 4 }}>
      <Text color={colors.foreground} fontSize={13}>
        {text}
      </Text>
      <MenuOverlay
        accessibilityTitle={label}
        items={items.map((item) => ({
          id: item.id,
          title: item.title,
          on: item.selected ?? false,
          group: "",
          disabled: item.disabled ?? false,
        }))}
        onSelect={(id) => items.find((item) => item.id === id)?.onPress()}
      />
    </View>
  );
}
