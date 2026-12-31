import { useAtomValue } from "@effect/atom-react";
import {
  artifactKindLabel,
  assembleArtifactDocument,
  jumpToLatestArtifactVersion,
  pinnedArtifactSelection,
  previousArtifactVersion,
  resolveArtifactView,
  selectArtifactVersion,
  setArtifactPanelTab,
  type ArtifactPanelTab,
} from "@t3tools/client-runtime/state/artifacts";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { ArtifactId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  ARTIFACT_IFRAME_SANDBOX,
  artifactDownloadFileName,
  artifactHasCompiledDocument,
} from "@t3tools/shared/artifact";
import { htmlRenderThemeMessage } from "@t3tools/shared/htmlRender";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react";
import {
  CheckIcon,
  Code2Icon,
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  EyeOffIcon,
  GitCompareIcon,
  HistoryIcon,
  RotateCcwIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import ChatMarkdown from "~/components/ChatMarkdown";
import { Button } from "~/components/ui/button";
import { ScrollArea } from "~/components/ui/scroll-area";
import { toastManager } from "~/components/ui/toast";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useHtmlRenderTheme } from "~/hooks/useHtmlRenderTheme";
import { artifactEnvironment } from "~/state/artifacts";
import { usePreparedConnection } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { ArtifactShareButton } from "../artifacts/ArtifactShareButton";
import { downloadTextFile } from "../artifacts/downloadTextFile";
import { ReadOnlySourcePreview } from "../files/AttachmentFilePreview";

interface AssembledState {
  readonly key: string;
  readonly html: string | null;
  readonly error: string | null;
}

export function ArtifactPanel(props: {
  readonly threadRef: ScopedThreadRef;
  readonly artifactId: string;
  /** The last open of this artifact; a new one naming a version moves the viewer there. */
  readonly request?: { readonly version?: number };
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const artifactId = ArtifactId.make(props.artifactId);
  const theme = useHtmlRenderTheme();
  const preparedConnection = usePreparedConnection(props.threadRef.environmentId);
  const httpBaseUrl =
    preparedConnection._tag === "Some" ? preparedConnection.value.httpBaseUrl : null;
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [selection, setSelection] = useState(() => pinnedArtifactSelection(props.request?.version));
  const [request, setRequest] = useState(props.request);
  if (request !== props.request) {
    setRequest(props.request);
    if (props.request?.version !== undefined) {
      setSelection(pinnedArtifactSelection(props.request.version));
    }
  }
  const [assembled, setAssembled] = useState<AssembledState | null>(null);
  const [mutating, setMutating] = useState(false);

  const restoreArtifact = useAtomCommand(artifactEnvironment.restore, { reportFailure: false });
  const setArtifactVisibility = useAtomCommand(artifactEnvironment.setVisibility, {
    reportFailure: false,
  });

  const listResult = useAtomValue(
    artifactEnvironment.subscribeList({
      environmentId: props.threadRef.environmentId,
      input: { threadId: props.threadRef.threadId, includeHidden: true },
    }),
  );

  const head = AsyncResult.isSuccess(listResult)
    ? (listResult.value.artifacts.find((entry) => entry.id === artifactId) ?? null)
    : null;

  const resolved = head ? resolveArtifactView(head, selection) : null;
  const activeVersion = resolved?.selectedVersion;
  const activeTab: ArtifactPanelTab = resolved?.activeTab ?? "preview";

  const versionsResult = useAtomValue(
    artifactEnvironment.versionsQuery({
      environmentId: props.threadRef.environmentId,
      input: { threadId: props.threadRef.threadId, artifactId, limit: 50 },
    }),
  );
  const versions = AsyncResult.isSuccess(versionsResult) ? versionsResult.value.versions : [];

  const sourceResult = useAtomValue(
    artifactEnvironment.readSourceQuery({
      environmentId: props.threadRef.environmentId,
      input: {
        threadId: props.threadRef.threadId,
        artifactId,
        ...(activeVersion !== undefined ? { version: activeVersion } : {}),
      },
    }),
  );
  const sourceData = AsyncResult.isSuccess(sourceResult) ? sourceResult.value : null;

  const isCompiledKind = head !== null && artifactHasCompiledDocument(head.latest.kind);

  const documentResult = useAtomValue(
    artifactEnvironment.readDocumentQuery({
      environmentId: props.threadRef.environmentId,
      input: {
        threadId: props.threadRef.threadId,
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
      environmentId: props.threadRef.environmentId,
      input: {
        threadId: props.threadRef.threadId,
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches immutable host-origin vendor chunks and assembles sandboxed srcdoc HTML
  useEffect(() => {
    if (!documentData || !documentKey) return;
    let cancelled = false;
    void assembleArtifactDocument({
      document: documentData,
      // A remote environment serves its own vendor chunks, not this app's origin.
      resolveUrl: (relativeUrl) =>
        httpBaseUrl === null
          ? relativeUrl
          : (resolveAssetUrl(httpBaseUrl, relativeUrl) ?? relativeUrl),
      fetcher: {
        fetchText: async (url) => {
          const response = await fetch(url);
          if (!response.ok) {
            throw new Error(`Failed to load artifact runtime (${response.status})`);
          }
          return response.text();
        },
      },
    }).then(
      (html) => {
        if (!cancelled) {
          setAssembled({ key: documentKey, html, error: null });
        }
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes live T3 theme updates into the sandboxed artifact iframe via postMessage
  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage(htmlRenderThemeMessage(theme), "*");
  }, [theme]);

  const { copyToClipboard, isCopied } = useCopyToClipboard();

  const handleCopy = () => {
    if (!sourceData) return;
    copyToClipboard(sourceData.content);
  };

  const handleDownload = () => {
    if (!head) return;
    const isHtmlDoc = isCompiledKind && assembledHtml !== null;
    const body = isHtmlDoc ? assembledHtml : sourceData?.content;
    if (body === undefined) return;
    const fileName = artifactDownloadFileName(
      head.latest.title,
      head.latest.kind,
      isHtmlDoc ? "document" : "source",
      head.latest.language,
    );
    downloadTextFile(fileName, body, isHtmlDoc ? "text/html" : "text/plain");
  };

  const handleRestore = async () => {
    if (!head || activeVersion === undefined || activeVersion === head.latest.version) return;
    setMutating(true);
    const result = await restoreArtifact({
      environmentId: props.threadRef.environmentId,
      input: { threadId: props.threadRef.threadId, artifactId, version: activeVersion },
    });
    setMutating(false);
    if (result._tag === "Success") {
      setSelection((prev) => jumpToLatestArtifactVersion(prev));
      toastManager.add({ title: gt`Restored artifact version` });
    } else {
      toastManager.add({ title: gt`Failed to restore artifact` });
    }
  };

  const handleToggleHidden = async () => {
    if (!head) return;
    const nextHidden = head.hiddenAt === null;
    setMutating(true);
    const result = await setArtifactVisibility({
      environmentId: props.threadRef.environmentId,
      input: { threadId: props.threadRef.threadId, artifactId, hidden: nextHidden },
    });
    setMutating(false);
    if (result._tag === "Success") {
      if (nextHidden) props.onClose();
    } else {
      toastManager.add({ title: gt`Failed to update artifact visibility` });
    }
  };

  if (!head || !resolved) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
        {AsyncResult.isInitial(listResult) ? gt`Loading artifact...` : gt`Artifact not found.`}
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="rounded bg-muted px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
            {artifactKindLabel(head.latest.kind)}
          </span>
          <span className="truncate text-sm font-medium">{head.latest.title}</span>
          {versions.length > 0 ? (
            <select
              aria-label={gt`Artifact version`}
              value={resolved.selectedVersion}
              onChange={(event) =>
                setSelection((prev) =>
                  selectArtifactVersion(prev, Number(event.target.value), head.latest.version),
                )
              }
              className="rounded border bg-background px-1.5 py-0.5 text-xs"
            >
              {versions.map((entry) => (
                <option key={entry.version} value={entry.version}>
                  {entry.version === head.latest.version
                    ? gt`v${entry.version} (latest)`
                    : `v${entry.version}`}
                </option>
              ))}
            </select>
          ) : (
            <span className="text-xs text-muted-foreground">{`v${resolved.selectedVersion}`}</span>
          )}
          {resolved.newerVersionAvailable !== null ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => setSelection((prev) => jumpToLatestArtifactVersion(prev))}
            >
              {gt`v${resolved.newerVersionAvailable} available`}
            </Button>
          ) : null}
        </div>

        <div className="flex items-center gap-1">
          <Button
            size="xs"
            variant={activeTab === "preview" ? "secondary" : "ghost"}
            onClick={() => setSelection((prev) => setArtifactPanelTab(prev, "preview"))}
          >
            <EyeIcon className="mr-1 size-3.5" />
            {gt`Preview`}
          </Button>
          <Button
            size="xs"
            variant={activeTab === "code" ? "secondary" : "ghost"}
            onClick={() => setSelection((prev) => setArtifactPanelTab(prev, "code"))}
          >
            <Code2Icon className="mr-1 size-3.5" />
            {gt`Code`}
          </Button>
          <Button
            size="xs"
            variant={activeTab === "changes" ? "secondary" : "ghost"}
            disabled={prevVersion === null}
            onClick={() => setSelection((prev) => setArtifactPanelTab(prev, "changes"))}
          >
            <GitCompareIcon className="mr-1 size-3.5" />
            {gt`Changes`}
          </Button>
          {resolved.isPinnedToOlder ? (
            <Button
              size="xs"
              variant="outline"
              disabled={mutating}
              onClick={() => void handleRestore()}
            >
              <RotateCcwIcon className="mr-1 size-3.5" />
              {gt`Restore`}
            </Button>
          ) : null}
          <Button size="icon-xs" variant="ghost" title={gt`Copy source`} onClick={handleCopy}>
            {isCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
          </Button>
          <Button size="icon-xs" variant="ghost" title={gt`Download`} onClick={handleDownload}>
            <DownloadIcon className="size-3.5" />
          </Button>
          <ArtifactShareButton
            threadRef={props.threadRef}
            artifactId={artifactId}
            version={resolved.selectedVersion}
          />
          <Button
            size="icon-xs"
            variant="ghost"
            title={head.hiddenAt === null ? gt`Hide artifact` : gt`Unhide artifact`}
            disabled={mutating}
            onClick={() => void handleToggleHidden()}
          >
            {head.hiddenAt === null ? (
              <EyeOffIcon className="size-3.5" />
            ) : (
              <HistoryIcon className="size-3.5" />
            )}
          </Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        {activeTab === "preview" ? (
          isCompiledKind ? (
            assembleError ? (
              <div className="p-4 text-sm text-destructive">{assembleError}</div>
            ) : assembledHtml !== null ? (
              <iframe
                ref={iframeRef}
                title={head.latest.title}
                sandbox={ARTIFACT_IFRAME_SANDBOX}
                srcDoc={assembledHtml}
                onLoad={() =>
                  iframeRef.current?.contentWindow?.postMessage(htmlRenderThemeMessage(theme), "*")
                }
                className="block h-full w-full border-0 bg-background"
              />
            ) : (
              <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
                {gt`Preparing artifact...`}
              </div>
            )
          ) : head.latest.kind === "markdown" && sourceData ? (
            <ScrollArea className="h-full">
              <div className="p-5">
                <ChatMarkdown cwd={undefined} text={sourceData.content} />
              </div>
            </ScrollArea>
          ) : sourceData ? (
            <ReadOnlySourcePreview
              name={artifactDownloadFileName(
                head.latest.title,
                head.latest.kind,
                "source",
                head.latest.language,
              )}
              text={sourceData.content}
            />
          ) : (
            <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
              {gt`Loading source...`}
            </div>
          )
        ) : activeTab === "code" ? (
          sourceData ? (
            <ReadOnlySourcePreview
              name={artifactDownloadFileName(
                head.latest.title,
                head.latest.kind,
                "source",
                head.latest.language,
              )}
              text={sourceData.content}
            />
          ) : (
            <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
              {gt`Loading source...`}
            </div>
          )
        ) : diffData ? (
          <ScrollArea className="h-full">
            <pre className="p-3 font-mono text-xs leading-5">
              {diffData.unifiedDiff
                .split("\n")
                .map((text, lineNumber) => ({
                  id: `${diffData.fromVersion}:${diffData.toVersion}:${lineNumber}`,
                  text,
                }))
                .map((entry) => {
                  const isAdd = entry.text.startsWith("+") && !entry.text.startsWith("+++");
                  const isRemove = entry.text.startsWith("-") && !entry.text.startsWith("---");
                  const isHunk = entry.text.startsWith("@@");
                  return (
                    <div
                      key={entry.id}
                      className={
                        isAdd
                          ? "bg-diff-addition/12 px-2 text-diff-addition"
                          : isRemove
                            ? "bg-diff-deletion/12 px-2 text-diff-deletion"
                            : isHunk
                              ? "bg-muted/70 px-2 text-muted-foreground"
                              : "px-2 text-foreground/90"
                      }
                    >
                      {entry.text || " "}
                    </div>
                  );
                })}
            </pre>
          </ScrollArea>
        ) : (
          <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
            {gt`No earlier version to compare.`}
          </div>
        )}
      </div>
    </div>
  );
}
