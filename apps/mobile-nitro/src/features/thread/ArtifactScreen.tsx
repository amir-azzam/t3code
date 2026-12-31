import { useAtomValue } from "@effect/atom-react";
import {
  artifactKindLabel,
  assembleArtifactDocument,
  findArtifactShare,
  jumpToLatestArtifactVersion,
  pinnedArtifactSelection,
  previousArtifactVersion,
  reachableArtifactShareUrls,
  resolveArtifactView,
  selectArtifactVersion,
  setArtifactPanelTab,
  type ArtifactPanelTab,
  type ArtifactViewSelection,
} from "@t3tools/client-runtime/state/artifacts";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ArtifactShareUrl } from "@t3tools/contracts/artifactShare";
import { ArtifactId } from "@t3tools/contracts/baseSchemas";
import { artifactHasCompiledDocument } from "@t3tools/shared/artifact";
import { htmlRenderThemeMessage } from "@t3tools/shared/htmlRender";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Option from "effect/Option";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { ScrollView, Text, View } from "nitro-ui-renderer";
import { useEffect, useRef, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { artifactEnvironment } from "../../state/artifacts.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession } from "../../state/server.ts";
import { copyText } from "../../platform/native.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { type PostToPage, WebView } from "../../ui/WebView.tsx";
import { useHtmlRenderTheme } from "./htmlRenderTheme.ts";

interface AssembledState {
  readonly key: string;
  readonly html: string | null;
  readonly error: string | null;
}

export function ArtifactScreen() {
  const m = useMessages();
  const colors = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const params = useRoute().params as DetailRoutes["Artifact"];
  const artifactId = ArtifactId.make(params.artifactId);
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
  const [assembled, setAssembled] = useState<AssembledState | null>(null);
  const [mutating, setMutating] = useState(false);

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
  const [shareStatus, setShareStatus] = useState<string | null>(null);
  /** The links to pick from, after Copy link or Share. */
  const [shareUrls, setShareUrls] = useState<ReadonlyArray<ArtifactShareUrl>>([]);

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
  const activeTab: ArtifactPanelTab = resolved?.activeTab ?? "preview";
  const isCompiledKind = head !== null && artifactHasCompiledDocument(head.latest.kind);

  const versionsResult = useAtomValue(
    artifactEnvironment.versionsQuery({
      environmentId: params.environmentId,
      input: { threadId: params.threadId, artifactId, limit: 50 },
    }),
  );
  const versions = AsyncResult.isSuccess(versionsResult) ? versionsResult.value.versions : [];

  const sourceResult = useAtomValue(
    artifactEnvironment.readSourceQuery({
      environmentId: params.environmentId,
      input: {
        threadId: params.threadId,
        artifactId,
        ...(activeVersion !== undefined ? { version: activeVersion } : {}),
      },
    }),
  );
  const sourceData = AsyncResult.isSuccess(sourceResult) ? sourceResult.value : null;

  const documentResult = useAtomValue(
    artifactEnvironment.readDocumentQuery({
      environmentId: params.environmentId,
      input: {
        threadId: params.threadId,
        artifactId,
        ...(activeVersion !== undefined ? { version: activeVersion } : {}),
      },
    }),
  );
  const documentData =
    isCompiledKind && AsyncResult.isSuccess(documentResult) ? documentResult.value : null;
  const documentKey = documentData ? `${documentData.artifactId}:${documentData.version}` : null;
  const assembledHtml =
    documentKey !== null && assembled?.key === documentKey ? assembled.html : null;
  const assembleError =
    documentKey !== null && assembled?.key === documentKey ? assembled.error : null;

  const prevVersion =
    activeVersion !== undefined ? previousArtifactVersion(versions, activeVersion) : null;

  const diffResult = useAtomValue(
    artifactEnvironment.diffQuery({
      environmentId: params.environmentId,
      input: {
        threadId: params.threadId,
        artifactId,
        fromVersion: prevVersion ?? activeVersion ?? 1,
        toVersion: activeVersion ?? 1,
      },
    }),
  );
  const diffData =
    activeTab === "changes" && prevVersion !== null && AsyncResult.isSuccess(diffResult)
      ? diffResult.value
      : null;

  useEffect(() => {
    if (!documentData || !documentKey) return;
    let cancelled = false;
    void assembleArtifactDocument({
      document: documentData,
      resolveUrl: (relativeUrl) => `${httpBaseUrl}${relativeUrl}`,
      fetcher: {
        fetchText: async (url) => {
          const response = await fetch(url);
          if (!response.ok) throw new Error(`Failed to load runtime (${response.status})`);
          return response.text();
        },
      },
    }).then(
      (html) => {
        if (!cancelled) setAssembled({ key: documentKey, html, error: null });
      },
      (error: unknown) => {
        if (!cancelled) {
          setAssembled({
            key: documentKey,
            html: null,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [documentData, documentKey, httpBaseUrl]);

  useEffect(() => {
    post.current?.(htmlRenderThemeMessage(theme));
  }, [theme]);

  const handleRestore = async () => {
    if (!head || activeVersion === undefined || activeVersion === head.latest.version) return;
    setMutating(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      artifactEnvironment.restore,
      {
        environmentId: params.environmentId,
        input: { threadId: params.threadId, artifactId, version: activeVersion },
      },
      { reportFailure: false },
    );
    setMutating(false);
    if (result._tag === "Success") {
      setSelection((prev) => jumpToLatestArtifactVersion(prev));
    }
  };

  const showShareUrls = (urls: ReadonlyArray<ArtifactShareUrl>) => {
    const reachable = reachableArtifactShareUrls(urls);
    setShareUrls(reachable);
    setShareStatus(
      reachable.length > 0
        ? m(msg("Tap a link to copy it."))
        : m(msg("No other device can open this link. Set up remote access first.")),
    );
  };

  // Creating is an upsert: an existing link keeps its address.
  const handleShare = async (version: number) => {
    setMutating(true);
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
      setShareStatus(m(msg("Could not share the artifact.")));
      return;
    }
    showShareUrls(result.value.urls);
    appAtomRegistry.refresh(sharesAtom);
  };

  // Reads the link as it is: its version and its expiry stay.
  const handleShowLink = async () => {
    if (!share) return;
    setMutating(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      artifactEnvironment.getShareUrls,
      { environmentId: params.environmentId, input: { shareId: share.shareId } },
      { reportFailure: false },
    );
    setMutating(false);
    if (result._tag !== "Success") {
      setShareUrls([]);
      setShareStatus(m(msg("Could not copy the link.")));
      return;
    }
    showShareUrls(result.value.urls);
  };

  const handleCopyUrl = (url: string) => {
    copyText(url);
    setShareStatus(m(msg`Link copied: ${{ url }}`));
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
      setShareStatus(m(msg("Stopped sharing")));
      appAtomRegistry.refresh(sharesAtom);
    } else {
      setShareStatus(m(msg("Could not stop sharing.")));
    }
  };

  const reachLabel = (reach: ArtifactShareUrl["reach"]) =>
    reach === "connect"
      ? m(msg("Anyone"))
      : reach === "tailnet"
        ? m(msg("Tailnet"))
        : m(msg("Local network"));

  const handleToggleHidden = async () => {
    if (!head) return;
    const nextHidden = head.hiddenAt === null;
    setMutating(true);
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
    if (result._tag === "Success" && nextHidden) {
      navigation.goBack();
    }
  };

  if (!head || !resolved) {
    return (
      <View
        layout={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}
        style={{ background: colors.screen }}
      >
        <Text color={colors.muted}>{m(msg("Loading artifact..."))}</Text>
      </View>
    );
  }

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
        <Text color={colors.muted} fontSize={12}>
          {`${artifactKindLabel(head.latest.kind)} · v${resolved.selectedVersion}`}
        </Text>
        {resolved.newerVersionAvailable !== null ? (
          <Pressable onPress={() => setSelection((prev) => jumpToLatestArtifactVersion(prev))}>
            <Text color={colors.primaryText} fontSize={12}>
              {m(msg`v${{ version: resolved.newerVersionAvailable }} available`)}
            </Text>
          </Pressable>
        ) : null}
        {versions.length > 1 ? (
          <Pressable
            onPress={() => {
              const idx = versions.findIndex((v) => v.version === resolved.selectedVersion);
              const next = versions[(idx + 1) % versions.length];
              if (next) {
                setSelection((prev) =>
                  selectArtifactVersion(prev, next.version, head.latest.version),
                );
              }
            }}
          >
            <Text color={colors.foreground} fontSize={12}>
              {m(msg("Switch version"))}
            </Text>
          </Pressable>
        ) : null}
        {(["preview", "code", "changes"] as const).map((tab) => (
          <Pressable
            key={tab}
            disabled={tab === "changes" && prevVersion === null}
            onPress={() => setSelection((prev) => setArtifactPanelTab(prev, tab))}
          >
            <Text color={activeTab === tab ? colors.primaryText : colors.muted} fontSize={12}>
              {tab === "preview"
                ? m(msg("Preview"))
                : tab === "code"
                  ? m(msg("Code"))
                  : m(msg("Changes"))}
            </Text>
          </Pressable>
        ))}
        {resolved.isPinnedToOlder ? (
          <Pressable disabled={mutating} onPress={() => void handleRestore()}>
            <Text color={colors.primaryText} fontSize={12}>
              {m(msg("Restore"))}
            </Text>
          </Pressable>
        ) : null}
        <Pressable
          onPress={() => {
            if (sourceData) copyText(sourceData.content);
          }}
        >
          <Text color={colors.foreground} fontSize={12}>
            {m(msg("Copy"))}
          </Text>
        </Pressable>
        {share ? (
          <Pressable disabled={mutating} onPress={() => void handleShowLink()}>
            <Text color={colors.primaryText} fontSize={12}>
              {m(msg("Copy link"))}
            </Text>
          </Pressable>
        ) : canShare ? (
          <Pressable disabled={mutating} onPress={() => void handleShare(resolved.selectedVersion)}>
            <Text color={colors.primaryText} fontSize={12}>
              {m(msg("Share"))}
            </Text>
          </Pressable>
        ) : null}
        {canShare && share && share.version !== resolved.selectedVersion ? (
          <Pressable disabled={mutating} onPress={() => void handleShare(resolved.selectedVersion)}>
            <Text color={colors.primaryText} fontSize={12}>
              {m(msg`Update link to v${{ version: resolved.selectedVersion }}`)}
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
        <Pressable disabled={mutating} onPress={() => void handleToggleHidden()}>
          <Text color={colors.muted} fontSize={12}>
            {head.hiddenAt === null ? m(msg("Hide")) : m(msg("Unhide"))}
          </Text>
        </Pressable>
      </View>
      <View layout={{ height: 1 }} style={{ background: colors.border }} />
      {shareStatus ? (
        <View layout={{ padding: 12, gap: 8 }}>
          <Text color={colors.muted} fontSize={12}>
            {shareStatus}
          </Text>
          {shareUrls.map((entry) => (
            <Pressable key={entry.url} onPress={() => handleCopyUrl(entry.url)}>
              <Text color={colors.primaryText} fontSize={12}>
                {`${reachLabel(entry.reach)} · ${entry.url}`}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      <View layout={{ flex: 1 }}>
        {activeTab === "preview" && isCompiledKind ? (
          assembleError ? (
            <View layout={{ padding: 16 }}>
              <Text color={colors.danger}>{assembleError}</Text>
            </View>
          ) : assembledHtml !== null ? (
            <WebView
              layout={{ flex: 1 }}
              source={{ html: assembledHtml }}
              allowedURLs={[]}
              ephemeral
              javaScriptEnabled
              onAttach={(send) => {
                post.current = send;
                send(htmlRenderThemeMessage(theme));
                return () => {
                  if (post.current === send) post.current = null;
                };
              }}
            />
          ) : (
            <View layout={{ padding: 16 }}>
              <Text color={colors.muted}>{m(msg("Preparing artifact..."))}</Text>
            </View>
          )
        ) : activeTab === "changes" ? (
          <ScrollView layout={{ flex: 1 }}>
            <View layout={{ padding: 12 }}>
              <Text color={colors.foreground} fontSize={12}>
                {diffData?.unifiedDiff ?? m(msg("No earlier version to compare."))}
              </Text>
            </View>
          </ScrollView>
        ) : (
          <ScrollView layout={{ flex: 1 }}>
            <View layout={{ padding: 12 }}>
              <Text color={colors.foreground} fontSize={12}>
                {sourceData?.content ?? m(msg("Loading source..."))}
              </Text>
            </View>
          </ScrollView>
        )}
      </View>
    </View>
  );
}
