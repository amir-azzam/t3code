import { useAtomValue } from "@effect/atom-react";
import {
  buildArtifactErrorFixDraft,
  loadAssembledArtifactDocument,
  pinnedArtifactSelection,
  previousArtifactVersion,
  resolveArtifactView,
  resolveSelectedArtifactVersion,
  type ArtifactPanelTab,
} from "@t3tools/client-runtime/state/artifacts";
import { ArtifactId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  artifactDownloadFileName,
  artifactHasCompiledDocument,
  type ArtifactRuntimeError,
  type ArtifactViewport,
} from "@t3tools/shared/artifact";
import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useGT } from "gt-react";
import { EyeIcon, EyeOffIcon, RotateCcwIcon } from "lucide-react";
import { useEffect, useState } from "react";

import ChatMarkdown from "~/components/ChatMarkdown";
import { Button } from "~/components/ui/button";
import { MenuItem, MenuSeparator } from "~/components/ui/menu";
import { toastManager } from "~/components/ui/toast";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useComposerHandleContext } from "~/composerHandleContext";
import { type ArtifactSurface, useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { artifactEnvironment } from "~/state/artifacts";
import { useEnvironmentQuery } from "~/state/query";
import { usePreparedConnection } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { ArtifactActions } from "../artifacts/ArtifactActions";
import { ArtifactChanges, ArtifactVersionSelect } from "../artifacts/ArtifactChanges";
import {
  ArtifactResponsiveFrame,
  ArtifactViewToggle,
  ArtifactViewportMenu,
  useArtifactDocument,
} from "../artifacts/ArtifactResponsiveFrame";
import { ArtifactShareButton } from "../artifacts/ArtifactShareButton";
import { downloadTextFile } from "../artifacts/downloadTextFile";
import { ReadOnlySourcePreview } from "../files/AttachmentFilePreview";

export function ArtifactPanel(props: {
  readonly threadRef: ScopedThreadRef;
  readonly artifactId: string;
  readonly request?: Pick<ArtifactSurface, "version" | "title" | "artifactKind">;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { threadRef, request } = props;
  const composer = useComposerHandleContext();
  const { environmentId, threadId } = threadRef;
  const artifactId = ArtifactId.make(props.artifactId);
  const connection = usePreparedConnection(environmentId);
  const baseUrl = connection._tag === "Some" ? connection.value.httpBaseUrl : null;
  const [tab, setTab] = useState<ArtifactPanelTab>("preview");
  const [viewport, setViewport] = useState<ArtifactViewport>("full");
  const [mutating, setMutating] = useState(false);
  const canRestore = useAtomValue(artifactEnvironment.restore.permissionAtom(environmentId));
  const canHide = useAtomValue(artifactEnvironment.setVisibility.permissionAtom(environmentId));
  const restore = useAtomCommand(artifactEnvironment.restore, { reportFailure: false });
  const setVisibility = useAtomCommand(artifactEnvironment.setVisibility, { reportFailure: false });
  const { copyToClipboard } = useCopyToClipboard();

  const list = useEnvironmentQuery(
    artifactEnvironment.subscribeList({
      environmentId,
      input: { threadId, includeHidden: true },
    }),
  );
  const head = list.data?.artifacts.find((entry) => entry.id === artifactId);
  const history = useEnvironmentQuery(
    artifactEnvironment.versionsQuery({
      environmentId,
      input: { threadId, artifactId, limit: 200 },
    }),
  );
  const resolved = head && resolveArtifactView(head, pinnedArtifactSelection(request?.version));
  const version = resolved?.selectedVersion;
  const recent = history.data?.versions ?? [];
  const older = useEnvironmentQuery(
    history.data?.hasMore && version && version <= (recent.at(-1)?.version ?? 0)
      ? artifactEnvironment.versionsQuery({
          environmentId,
          input: { threadId, artifactId, beforeVersion: version + 1, limit: 200 },
        })
      : null,
  );
  const versions =
    older.data && version
      ? [...recent.filter((entry) => entry.version > version), ...older.data.versions]
      : recent;
  const selected = head && version ? resolveSelectedArtifactVersion(head, versions, version) : null;
  const compiled = selected !== null && artifactHasCompiledDocument(selected.kind);
  const active = tab === "preview" && selected?.kind === "code" ? "code" : tab;
  const target = selected && {
    environmentId,
    input: { threadId, artifactId, version: selected.version },
  };
  const source = useEnvironmentQuery(
    target && (active === "code" || (active === "preview" && !compiled))
      ? artifactEnvironment.readSourceQuery(target)
      : null,
  );
  const document = useEnvironmentQuery(
    target && active === "preview" && compiled
      ? artifactEnvironment.readDocumentQuery(target)
      : null,
  );
  const { state, retry } = useArtifactDocument(document.data, baseUrl);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the tab is rendered by the right panel host outside this viewer
  useEffect(() => {
    if (selected && (request?.title !== selected.title || request.artifactKind !== selected.kind))
      useRightPanelStore.getState().setArtifactMetadata(threadRef, artifactId, selected);
  }, [threadRef, artifactId, selected, request]);

  if (!head || !selected || !resolved || !target) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
        {list.error ??
          history.error ??
          older.error ??
          (!list.data || !history.data || older.isPending
            ? gt`Loading artifact...`
            : gt`Artifact not found.`)}
        {head && resolved?.isPinnedToOlder && (
          <Button
            variant="ghost"
            size="xs"
            onClick={() =>
              useRightPanelStore
                .getState()
                .openArtifact(threadRef, { artifactId, title: head.latest.title })
            }
          >{gt`Go to v${head.latest.version}`}</Button>
        )}
      </div>
    );
  }

  const { title, kind, language } = selected;
  const sourceName = artifactDownloadFileName(title, kind, "source", language);
  const responsive = active === "preview" && (kind === "react" || kind === "html");
  const choose = (value: number) => {
    const next = resolveSelectedArtifactVersion(head, versions, value);
    if (next)
      useRightPanelStore.getState().openArtifact(threadRef, {
        artifactId,
        title: next.title,
        ...(value === head.latest.version ? {} : { version: value }),
      });
  };
  const sourceAction = async (copy: boolean) => {
    try {
      const data =
        source.data ??
        (await Effect.runPromise(
          AtomRegistry.getResult(appAtomRegistry, artifactEnvironment.readSourceQuery(target)),
        ));
      if (copy) copyToClipboard(data.content);
      else downloadTextFile(sourceName, data.content, "text/plain");
    } catch {
      toastManager.add({ title: gt`Could not load source.` });
    }
  };
  const downloadHtml = async () => {
    try {
      const result =
        state.status === "ready"
          ? state
          : await loadAssembledArtifactDocument(
              await Effect.runPromise(
                AtomRegistry.getResult(
                  appAtomRegistry,
                  artifactEnvironment.readDocumentQuery(target),
                ),
              ),
              baseUrl,
            );
      if (result.status !== "ready") {
        toastManager.add({ title: gt`Could not download HTML.` });
        return;
      }
      downloadTextFile(
        artifactDownloadFileName(title, kind, "document", language),
        result.html,
        "text/html",
      );
    } catch {
      toastManager.add({ title: gt`Could not download HTML.` });
    }
  };
  const handleRestore = async () => {
    setMutating(true);
    const result = await restore(target);
    setMutating(false);
    if (result._tag === "Success") choose(head.latest.version);
    else toastManager.add({ title: gt`Failed to restore artifact` });
  };
  const toggleHidden = async () => {
    setMutating(true);
    const hidden = head.hiddenAt === null;
    const result = await setVisibility({ environmentId, input: { threadId, artifactId, hidden } });
    setMutating(false);
    if (result._tag !== "Success")
      toastManager.add({ title: gt`Failed to update artifact visibility` });
    else if (hidden) props.onClose();
  };
  const fix = (error: ArtifactRuntimeError) => {
    const draft = buildArtifactErrorFixDraft({
      ...threadRef,
      artifactId,
      version: selected.version,
      kind,
      title,
      error,
    });
    const store = useComposerDraftStore.getState();
    store.addThreadContexts(threadRef, [draft.context], { insertAtCaret: false });
    const prompt = store.getComposerDraft(threadRef)?.prompt ?? "";
    store.setPrompt(threadRef, [prompt, draft.text].filter(Boolean).join("\n\n"));
    composer?.current?.focusAtEnd();
  };
  return (
    <div className="@container flex h-full min-h-0 flex-col bg-background">
      <div className="flex h-10 shrink-0 items-center gap-2 overflow-x-auto border-b px-3">
        <ArtifactViewToggle
          value={active}
          onChange={setTab}
          preview={kind !== "code"}
          changes={previousArtifactVersion(versions, selected.version) !== null}
        />
        <div className="ms-auto flex shrink-0 items-center gap-1">
          {responsive && <ArtifactViewportMenu value={viewport} onChange={setViewport} />}
          <ArtifactVersionSelect
            label={gt`Artifact version`}
            versions={versions}
            value={selected.version}
            latest={head.latest.version}
            onChange={choose}
          />
          {resolved.isPinnedToOlder && (
            <Button
              size="xs"
              variant="outline"
              onClick={() => choose(head.latest.version)}
            >{gt`Go to v${head.latest.version}`}</Button>
          )}
          <ArtifactShareButton
            threadRef={threadRef}
            artifactId={artifactId}
            version={selected.version}
          />
          <ArtifactActions
            copy={() => void sourceAction(true)}
            downloadSource={() => void sourceAction(false)}
            downloadHtml={compiled ? () => void downloadHtml() : null}
          >
            <MenuSeparator />
            {resolved.isPinnedToOlder && (
              <MenuItem disabled={mutating || !canRestore} onClick={() => void handleRestore()}>
                <RotateCcwIcon />
                {gt`Restore version`}
              </MenuItem>
            )}
            <MenuItem disabled={mutating || !canHide} onClick={() => void toggleHidden()}>
              {head.hiddenAt === null ? (
                <>
                  <EyeOffIcon />
                  {gt`Hide`}
                </>
              ) : (
                <>
                  <EyeIcon />
                  {gt`Unhide`}
                </>
              )}
            </MenuItem>
          </ArtifactActions>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        {active === "changes" ? (
          <ArtifactChanges
            key={selected.version}
            selected={selected}
            versions={versions}
            latest={head.latest.version}
            threadRef={threadRef}
          />
        ) : active === "preview" && compiled ? (
          document.error || state.status === "error" ? (
            <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
              {document.error ?? gt`Could not load preview.`}
              <Button
                size="xs"
                variant="outline"
                onClick={document.error ? document.refresh : retry}
              >{gt`Retry`}</Button>
            </div>
          ) : state.status === "ready" ? (
            <ArtifactResponsiveFrame
              key={selected.version}
              title={title}
              html={state.html}
              viewport={responsive ? viewport : "full"}
              onFix={fix}
            />
          ) : (
            <p className="p-4 text-sm text-muted-foreground">{gt`Preparing artifact...`}</p>
          )
        ) : !source.data ? (
          <p className="p-4 text-sm text-muted-foreground">
            {source.error ?? gt`Loading source...`}
          </p>
        ) : active === "preview" && kind === "markdown" ? (
          <div className="h-full overflow-auto p-5">
            <ChatMarkdown cwd={undefined} text={source.data.content} />
          </div>
        ) : (
          <ReadOnlySourcePreview name={sourceName} text={source.data.content} />
        )}
      </div>
    </div>
  );
}
