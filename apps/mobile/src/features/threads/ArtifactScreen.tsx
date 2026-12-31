import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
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
import type { ArtifactShareUrl } from "@t3tools/contracts/artifactShare";
import { ArtifactId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { artifactHasCompiledDocument } from "@t3tools/shared/artifact";
import { htmlRenderThemeMessage } from "@t3tools/shared/htmlRender";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Clipboard from "expo-clipboard";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { WebView } from "react-native-webview";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { artifactEnvironment } from "../../state/artifacts";
import { useEnvironmentQuery } from "../../state/query";
import { environmentSession } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useHtmlRenderTheme } from "./HtmlRenderWebView";

type ArtifactScreenProps = StaticScreenProps<{
  readonly environmentId: string;
  readonly threadId: string;
  readonly artifactId: string;
  readonly title?: string;
  /** Opens pinned to this version. A link gives it as text. */
  readonly version?: number | string;
}>;

interface AssembledState {
  readonly key: string;
  readonly html: string | null;
  readonly error: string | null;
}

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
  const canShare = useAtomValue(artifactEnvironment.createShare.permissionAtom(environmentId));
  const canRevoke = useAtomValue(artifactEnvironment.revokeShare.permissionAtom(environmentId));
  const sharesQuery = useEnvironmentQuery(
    artifactEnvironment.listSharesQuery({ environmentId, input: {} }),
  );
  const getShareUrls = useAtomCommand(artifactEnvironment.getShareUrls, { reportFailure: false });
  const share = findArtifactShare(sharesQuery.data?.shares ?? [], threadId, artifactId);
  const [shareStatus, setShareStatus] = useState<string | null>(null);
  /** The links to pick from, after Copy link or Share. */
  const [shareUrls, setShareUrls] = useState<ReadonlyArray<ArtifactShareUrl>>([]);

  const [selection, setSelection] = useState<ArtifactViewSelection | undefined>(() =>
    pinnedArtifactSelection(Number(route.params.version) || undefined),
  );
  const [assembled, setAssembled] = useState<AssembledState | null>(null);
  const [mutating, setMutating] = useState(false);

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
  const activeTab: ArtifactPanelTab = resolved?.activeTab ?? "preview";
  const isCompiledKind = head !== null && artifactHasCompiledDocument(head.latest.kind);

  const versionsResult = useAtomValue(
    artifactEnvironment.versionsQuery({
      environmentId,
      input: { threadId, artifactId, limit: 50 },
    }),
  );
  const versions = AsyncResult.isSuccess(versionsResult) ? versionsResult.value.versions : [];

  const sourceResult = useAtomValue(
    artifactEnvironment.readSourceQuery({
      environmentId,
      input: {
        threadId,
        artifactId,
        ...(activeVersion !== undefined ? { version: activeVersion } : {}),
      },
    }),
  );
  const sourceData = AsyncResult.isSuccess(sourceResult) ? sourceResult.value : null;

  const documentResult = useAtomValue(
    artifactEnvironment.readDocumentQuery({
      environmentId,
      input: {
        threadId,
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
      environmentId,
      input: {
        threadId,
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches immutable host-origin vendor chunks and assembles sandboxed WebView HTML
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes live theme updates to the native WebView
  useEffect(() => {
    webViewRef.current?.injectJavaScript(
      `window.postMessage(${JSON.stringify(htmlRenderThemeMessage(theme))}, "*"); true;`,
    );
  }, [theme]);

  const handleRestore = async () => {
    if (!head || activeVersion === undefined || activeVersion === head.latest.version) return;
    setMutating(true);
    const result = await restoreArtifact({
      environmentId,
      input: { threadId, artifactId, version: activeVersion },
    });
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
        ? gt`Tap a link to copy it.`
        : gt`No other device can open this link. Set up remote access first.`,
    );
  };

  // Creating is an upsert: an existing link keeps its address.
  const handleShare = async (version: number) => {
    setMutating(true);
    const result = await createShare({
      environmentId,
      input: { threadId, artifactId, version },
    });
    setMutating(false);
    if (result._tag !== "Success") {
      setShareUrls([]);
      setShareStatus(gt`Could not share the artifact.`);
      return;
    }
    showShareUrls(result.value.urls);
    sharesQuery.refresh();
  };

  // Reads the link as it is: its version and its expiry stay.
  const handleShowLink = async () => {
    if (!share) return;
    setMutating(true);
    const result = await getShareUrls({ environmentId, input: { shareId: share.shareId } });
    setMutating(false);
    if (result._tag !== "Success") {
      setShareUrls([]);
      setShareStatus(gt`Could not copy the link.`);
      return;
    }
    showShareUrls(result.value.urls);
  };

  const handleCopyUrl = async (url: string) => {
    await Clipboard.setStringAsync(url);
    setShareStatus(gt`Link copied: ${url}`);
  };

  const handleStopSharing = async () => {
    if (!share) return;
    setMutating(true);
    const result = await revokeShare({ environmentId, input: { shareId: share.shareId } });
    setMutating(false);
    if (result._tag === "Success") {
      setShareUrls([]);
      setShareStatus(gt`Stopped sharing`);
      sharesQuery.refresh();
    } else {
      setShareStatus(gt`Could not stop sharing.`);
    }
  };

  const reachLabel = (reach: ArtifactShareUrl["reach"]) =>
    reach === "connect" ? gt`Anyone` : reach === "tailnet" ? gt`Tailnet` : gt`Local network`;

  const handleToggleHidden = async () => {
    if (!head) return;
    const nextHidden = head.hiddenAt === null;
    setMutating(true);
    const result = await setArtifactVisibility({
      environmentId,
      input: { threadId, artifactId, hidden: nextHidden },
    });
    setMutating(false);
    if (result._tag === "Success" && nextHidden) {
      navigation.goBack();
    }
  };

  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={head?.latest.title ?? route.params.title ?? gt`Artifact`}
        onClose={() => navigation.goBack()}
        closeAccessibilityLabel={gt`Close artifact`}
      />

      {head && resolved ? (
        <>
          <View className="flex-row flex-wrap items-center gap-2 border-b border-border px-3 py-2">
            <Text className="text-xs text-foreground-muted">
              {`${artifactKindLabel(head.latest.kind)} · v${resolved.selectedVersion}`}
            </Text>
            {resolved.newerVersionAvailable !== null ? (
              <Pressable
                onPress={() => setSelection((prev) => jumpToLatestArtifactVersion(prev))}
                className="rounded-md bg-surface-subtle px-2 py-1"
              >
                <Text className="text-xs font-medium text-foreground">
                  {gt`Jump to v${resolved.newerVersionAvailable}`}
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
                className="rounded-md bg-surface-subtle px-2 py-1"
              >
                <Text className="text-xs text-foreground">{gt`Switch version`}</Text>
              </Pressable>
            ) : null}
            {(["preview", "code", "changes"] as const).map((tab) => (
              <Pressable
                key={tab}
                disabled={tab === "changes" && prevVersion === null}
                onPress={() => setSelection((prev) => setArtifactPanelTab(prev, tab))}
                className={`rounded-md px-2 py-1 ${activeTab === tab ? "bg-surface-strong" : "bg-surface-subtle"}`}
              >
                <Text className="text-xs text-foreground">
                  {tab === "preview" ? gt`Preview` : tab === "code" ? gt`Code` : gt`Changes`}
                </Text>
              </Pressable>
            ))}
            {resolved.isPinnedToOlder ? (
              <Pressable
                disabled={mutating}
                onPress={() => void handleRestore()}
                className="rounded-md bg-surface-subtle px-2 py-1"
              >
                <Text className="text-xs text-foreground">{gt`Restore`}</Text>
              </Pressable>
            ) : null}
            <Pressable
              onPress={() => {
                if (sourceData) void Clipboard.setStringAsync(sourceData.content);
              }}
              className="rounded-md bg-surface-subtle px-2 py-1"
            >
              <Text className="text-xs text-foreground">{gt`Copy`}</Text>
            </Pressable>
            {share ? (
              <Pressable
                disabled={mutating}
                onPress={() => void handleShowLink()}
                className="rounded-md bg-surface-subtle px-2 py-1"
              >
                <Text className="text-xs text-foreground">{gt`Copy link`}</Text>
              </Pressable>
            ) : canShare ? (
              <Pressable
                disabled={mutating || sharesQuery.isPending}
                onPress={() => void handleShare(resolved.selectedVersion)}
                className="rounded-md bg-surface-subtle px-2 py-1"
              >
                <Text className="text-xs text-foreground">{gt`Share`}</Text>
              </Pressable>
            ) : null}
            {canShare && share && share.version !== resolved.selectedVersion ? (
              <Pressable
                disabled={mutating}
                onPress={() => void handleShare(resolved.selectedVersion)}
                className="rounded-md bg-surface-subtle px-2 py-1"
              >
                <Text className="text-xs text-foreground">
                  {gt`Update link to v${resolved.selectedVersion}`}
                </Text>
              </Pressable>
            ) : null}
            {canRevoke && share ? (
              <Pressable
                disabled={mutating}
                onPress={() => void handleStopSharing()}
                className="rounded-md bg-surface-subtle px-2 py-1"
              >
                <Text className="text-xs text-foreground">{gt`Stop sharing`}</Text>
              </Pressable>
            ) : null}
            <Pressable
              disabled={mutating}
              onPress={() => void handleToggleHidden()}
              className="rounded-md bg-surface-subtle px-2 py-1"
            >
              <Text className="text-xs text-foreground">
                {head.hiddenAt === null ? gt`Hide` : gt`Unhide`}
              </Text>
            </Pressable>
          </View>

          {shareStatus ? (
            <View className="gap-2 border-b border-border px-3 py-2">
              <Text selectable className="text-xs text-foreground-muted">
                {shareStatus}
              </Text>
              {shareUrls.map((entry) => (
                <Pressable
                  key={entry.url}
                  accessibilityRole="button"
                  onPress={() => void handleCopyUrl(entry.url)}
                  className="rounded-md bg-surface-subtle px-2 py-1"
                >
                  <Text className="text-xs font-medium text-foreground">
                    {reachLabel(entry.reach)}
                  </Text>
                  <Text numberOfLines={1} className="text-xs text-foreground-muted">
                    {entry.url}
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : null}

          <View className="flex-1">
            {activeTab === "preview" && isCompiledKind ? (
              assembleError ? (
                <Text className="p-4 text-sm text-danger">{assembleError}</Text>
              ) : assembledHtml !== null ? (
                <WebView
                  ref={webViewRef}
                  originWhitelist={["about:*", "data:*"]}
                  source={{ html: assembledHtml }}
                  javaScriptEnabled
                  incognito
                  onShouldStartLoadWithRequest={(req) =>
                    req.url === "about:blank" || req.url.startsWith("data:")
                  }
                  onLoadEnd={() => {
                    webViewRef.current?.injectJavaScript(
                      `window.postMessage(${JSON.stringify(htmlRenderThemeMessage(theme))}, "*"); true;`,
                    );
                  }}
                />
              ) : (
                <Text className="p-4 text-sm text-foreground-muted">{gt`Preparing artifact...`}</Text>
              )
            ) : activeTab === "changes" ? (
              <ScrollView className="flex-1 p-3">
                <Text selectable className="font-mono text-xs text-foreground">
                  {diffData?.unifiedDiff ?? gt`No earlier version to compare.`}
                </Text>
              </ScrollView>
            ) : (
              <ScrollView className="flex-1 p-3">
                <Text selectable className="font-mono text-xs text-foreground">
                  {sourceData?.content ?? gt`Loading source...`}
                </Text>
              </ScrollView>
            )}
          </View>
        </>
      ) : (
        <Text className="p-6 text-sm text-foreground-muted">{gt`Loading artifact...`}</Text>
      )}
    </View>
  );
}
