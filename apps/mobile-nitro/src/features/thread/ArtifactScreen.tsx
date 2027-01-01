import { useAtomValue } from "@effect/atom-react";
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
import { useEffect, useRef, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { copyText } from "../../platform/native.ts";
import type { DetailRoutes } from "../../routes.ts";
import { artifactEnvironment } from "../../state/artifacts.ts";
import { addComposerDraftRecord, readComposerDraft } from "../../state/composerDrafts.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession } from "../../state/server.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { type PostToPage, WebView } from "../../ui/WebView.tsx";
import { queueComposerDraft } from "./Composer.tsx";
import { useHtmlRenderTheme } from "./htmlRenderTheme.ts";

const EMPTY_RESULT_ATOM = Atom.make(AsyncResult.initial<never, never>(false));
// Nitro WebView does not support CSS scale transforms, so offer presets that fit without clipping.
const VIEWPORT_KEYS: ReadonlyArray<ArtifactViewport> = ["full", "mobile"];

export function ArtifactScreen() {
  const m = useMessages();
  const colors = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const params = useRoute().params as DetailRoutes["Artifact"];
  const artifactId = ArtifactId.make(params.artifactId);
  const threadRef = { environmentId: params.environmentId, threadId: params.threadId };
  const theme = useHtmlRenderTheme();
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

  const sharesAtom = artifactEnvironment.listSharesQuery({
    environmentId: params.environmentId,
    input: {},
  });
  const sharesResult = useAtomValue(sharesAtom);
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
  const versions = AsyncResult.isSuccess(versionsResult) ? versionsResult.value.versions : [];
  const selected =
    head && activeVersion !== undefined
      ? resolveSelectedArtifactVersion(head, versions, activeVersion)
      : null;

  const kind = selected?.kind ?? head?.latest.kind;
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

  const documentKey = documentData
    ? `${params.environmentId}:${params.threadId}:${documentData.artifactId}:${documentData.version}`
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
      setSelection((prev) => jumpToLatestArtifactVersion(prev));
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
    if (!share) return;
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
    if (!share) return;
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
      setShowShareSheet(false);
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

  const handleFixWithAgent = () => {
    if (!selected || !activeRuntimeError) return;
    const draft = buildArtifactErrorFixDraft({
      environmentId: params.environmentId,
      threadId: params.threadId,
      artifactId,
      version: selected.version,
      kind: selected.kind,
      title: selected.title,
      error: activeRuntimeError,
    });
    const draftKey = `${params.environmentId}:${params.threadId}`;
    const ok = addComposerDraftRecord(draftKey, draft.context);
    if (!ok) {
      setStatusMessage(m(msg("Could not add error to draft.")));
      return;
    }
    const ref = formatComposerContextReference({
      kind: draft.context.kind,
      contextId: draft.context.contextId,
      label: draft.context.label,
    });
    const existing = readComposerDraft(draftKey).text;
    const next = [existing, `${ref}\n${draft.text}`].filter(Boolean).join("\n\n");
    queueComposerDraft(threadRef, next, "replace");
    navigation.navigate("Thread", {
      environmentId: params.environmentId,
      threadId: params.threadId,
      title: "",
      subtitle: "",
    });
  };

  const reachLabel = (reach: ArtifactShareUrl["reach"]) =>
    reach === "connect"
      ? m(msg("Anyone"))
      : reach === "tailnet"
        ? m(msg("Tailnet"))
        : m(msg("Local network"));

  if (!head || !resolved || !selected) {
    const loading = AsyncResult.isInitial(listResult) || AsyncResult.isInitial(versionsResult);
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

  const viewportWidth = ARTIFACT_VIEWPORT_PRESETS[viewport];
  const diffLines = diffData ? parseUnifiedDiffLines(diffData.unifiedDiff) : [];

  return (
    <View layout={{ flex: 1 }} style={{ background: colors.screen }}>
      <View
        layout={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 10,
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
            disabled={tab === "changes" && prevVersion === null}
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

        <Pressable onPress={() => setShowVersions((prev) => !prev)}>
          <Text color={colors.foreground} fontSize={13}>{`v${selected.version} ▾`}</Text>
        </Pressable>

        {resolved.newerVersionAvailable !== null ? (
          <Pressable onPress={jumpToLatest}>
            <Text color={colors.primaryText} fontSize={13}>
              {m(msg`Go to v${{ version: resolved.newerVersionAvailable }}`)}
            </Text>
          </Pressable>
        ) : null}

        {activeTab === "preview" && isResponsiveKind ? (
          <Pressable
            onPress={() => {
              const idx = VIEWPORT_KEYS.indexOf(viewport);
              setViewport(VIEWPORT_KEYS[(idx + 1) % VIEWPORT_KEYS.length] ?? "full");
            }}
          >
            <Text color={colors.muted} fontSize={12}>
              {viewport === "full" ? m(msg("Full")) : viewport === "tablet" ? "768px" : "390px"}
            </Text>
          </Pressable>
        ) : null}

        {share ? (
          <Pressable disabled={mutating} onPress={() => void handleShowLink()}>
            <Text color={colors.primaryText} fontSize={13}>
              {m(msg("Copy link"))}
            </Text>
          </Pressable>
        ) : canShare ? (
          <Pressable
            disabled={mutating || !AsyncResult.isSuccess(sharesResult)}
            onPress={() => void handleShare(selected.version)}
          >
            <Text color={colors.primaryText} fontSize={13}>
              {m(msg("Share"))}
            </Text>
          </Pressable>
        ) : null}

        {canRestore && resolved.isPinnedToOlder ? (
          <Pressable disabled={mutating} onPress={() => void handleRestore()}>
            <Text color={colors.primaryText} fontSize={13}>
              {m(msg("Restore"))}
            </Text>
          </Pressable>
        ) : null}

        {sourceData ? (
          <Pressable
            onPress={() => {
              copyText(sourceData.content);
              setStatusMessage(m(msg("Source copied")));
            }}
          >
            <Text color={colors.foreground} fontSize={13}>
              {m(msg("Copy"))}
            </Text>
          </Pressable>
        ) : null}

        {canHide ? (
          <Pressable disabled={mutating} onPress={() => void handleToggleHidden()}>
            <Text color={colors.muted} fontSize={13}>
              {head.hiddenAt === null ? m(msg("Hide")) : m(msg("Unhide"))}
            </Text>
          </Pressable>
        ) : null}
      </View>
      <View layout={{ height: 1 }} style={{ background: colors.border }} />

      {showVersions && versions.length > 0 ? (
        <View layout={{ padding: 12, gap: 6 }} style={{ background: colors.cardAlt }}>
          {versions.map((entry) => (
            <Pressable
              key={entry.version}
              onPress={() => {
                selectVersion(entry.version, head.latest.version);
                setShowVersions(false);
              }}
            >
              <Text
                color={entry.version === selected.version ? colors.primaryText : colors.foreground}
                fontSize={13}
              >
                {entry.note
                  ? `v${entry.version} · ${entry.note}`
                  : `v${entry.version} · ${artifactKindLabel(entry.kind)}`}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      {showShareSheet ? (
        <View layout={{ padding: 12, gap: 8 }} style={{ background: colors.cardAlt }}>
          {shareUrls.map((entry) => (
            <Pressable key={entry.url} onPress={() => handleCopyUrl(entry.url)}>
              <Text color={colors.primaryText} fontSize={13}>
                {`${reachLabel(entry.reach)} · ${m(msg("Copy link"))}`}
              </Text>
            </Pressable>
          ))}
          <View layout={{ flexDirection: "row", gap: 12 }}>
            {canShare && share && share.version !== selected.version ? (
              <Pressable disabled={mutating} onPress={() => void handleShare(selected.version)}>
                <Text color={colors.primaryText} fontSize={12}>
                  {m(msg`Update link to v${{ version: selected.version }}`)}
                </Text>
              </Pressable>
            ) : null}
            {canRevoke && share ? (
              <Pressable disabled={mutating} onPress={() => void handleStopSharing()}>
                <Text color={colors.muted} fontSize={12}>
                  {m(msg("Stop sharing"))}
                </Text>
              </Pressable>
            ) : null}
            <Pressable onPress={() => setShowShareSheet(false)}>
              <Text color={colors.muted} fontSize={12}>
                {m(msg("Close"))}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {statusMessage ? (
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
          <Pressable onPress={handleFixWithAgent}>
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
            <View layout={{ flex: 1, alignItems: "center" }}>
              <WebView
                layout={
                  viewportWidth !== null
                    ? { flex: 1, width: viewportWidth }
                    : { flex: 1, width: "100%" }
                }
                source={{ html: assembledHtml }}
                allowedURLs={[]}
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
                  send(htmlRenderThemeMessage(theme));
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
                  <Pressable
                    onPress={() => {
                      const candidates = versions.filter((v) => v.version !== comparison.toVersion);
                      const idx = candidates.findIndex((v) => v.version === comparison.fromVersion);
                      const next = candidates[(idx + 1) % candidates.length];
                      if (next) setCompareFrom(next.version);
                    }}
                  >
                    <Text
                      color={colors.foreground}
                      fontSize={12}
                    >{`v${comparison.fromVersion} ▾`}</Text>
                  </Pressable>
                  <Text color={colors.muted} fontSize={12}>
                    →
                  </Text>
                  <Pressable
                    onPress={() => {
                      const candidates = versions.filter(
                        (v) => v.version !== comparison.fromVersion,
                      );
                      const idx = candidates.findIndex((v) => v.version === comparison.toVersion);
                      const next = candidates[(idx + 1) % candidates.length];
                      if (next) setCompareTo(next.version);
                    }}
                  >
                    <Text
                      color={colors.foreground}
                      fontSize={12}
                    >{`v${comparison.toVersion} ▾`}</Text>
                  </Pressable>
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
              <Text
                color={AsyncResult.isFailure(sourceResult) ? colors.danger : colors.foreground}
                fontSize={12}
              >
                {AsyncResult.isFailure(sourceResult)
                  ? m(msg("Could not load source."))
                  : (sourceData?.content ?? m(msg("Loading source...")))}
              </Text>
            </View>
          </ScrollView>
        )}
      </View>
    </View>
  );
}
