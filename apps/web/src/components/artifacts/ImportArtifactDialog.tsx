import { useAtomValue } from "@effect/atom-react";
import {
  artifactKindLabel,
  fetchSharedArtifactPayload,
  parseArtifactShareUrl,
  parsePublicArtifactFile,
  toPublicArtifactSource,
} from "@t3tools/client-runtime/state/artifacts";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { PublicArtifactSource } from "@t3tools/contracts/artifactShare";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate, useParams } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useRightPanelStore } from "../../rightPanelStore";
import { artifactEnvironment } from "../../state/artifacts";
import { useVisibleThreadShells } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams, resolveThreadRouteTarget } from "../../threadRoutes";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import {
  artifactImportDialogAtom,
  closeArtifactImportDialog,
  type ArtifactImportRequest,
} from "./artifactImportDialogState";

export function ArtifactImportDialogHost() {
  const request = useAtomValue(artifactImportDialogAtom);
  const threadRef = useParams({
    strict: false,
    select: (params) => {
      const target = resolveThreadRouteTarget(params);
      return target?.kind === "server" ? target.threadRef : null;
    },
  });
  if (request === null) return null;
  return <ImportArtifactDialog key={request.id} request={request} threadRef={threadRef} />;
}

function ImportArtifactDialog({
  request,
  threadRef: openThreadRef,
}: {
  readonly request: ArtifactImportRequest;
  readonly threadRef: ScopedThreadRef | null;
}) {
  const gt = useGT();
  // The link stays in the dialog until a thread is chosen, open or not.
  const [chosenThreadKey, setChosenThreadKey] = useState<string | null>(null);
  const threadRef =
    chosenThreadKey === null ? openThreadRef : parseScopedThreadKey(chosenThreadKey);
  const [url, setUrl] = useState(request.initialUrl);
  const [source, setSource] = useState<PublicArtifactSource | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadFromUrl = async () => {
    if (parseArtifactShareUrl(url) === null) {
      setError(gt`Paste a shared artifact link.`);
      return;
    }
    setBusy(true);
    setError(null);
    const next = await fetchSharedArtifactPayload(url).then(toPublicArtifactSource, () => null);
    setBusy(false);
    setSource(next);
    if (next === null) setError(gt`This shared artifact is not available.`);
  };

  const loadFromFile = async (file: File | undefined) => {
    if (!file) return;
    const next = parsePublicArtifactFile(await file.text());
    setSource(next);
    setError(next === null ? gt`This file is not an exported artifact.` : null);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) closeArtifactImportDialog();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Import shared artifact</T>
          </DialogTitle>
          <DialogDescription>
            <T>Paste a share link or choose an exported file. It becomes a new artifact here.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            <form
              className="flex items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void loadFromUrl();
              }}
            >
              <Input
                aria-label={gt`Share link`}
                placeholder={gt`Share link`}
                value={url}
                onChange={(event) => {
                  setUrl(event.target.value);
                  setSource(null);
                }}
              />
              <Button type="submit" size="sm" variant="outline" disabled={busy || url === ""}>
                <T>Preview</T>
              </Button>
            </form>
            <Input
              type="file"
              accept=".json,application/json"
              aria-label={gt`Artifact file`}
              onChange={(event) => void loadFromFile(event.target.files?.[0])}
            />
            {source ? (
              <div className="flex items-center gap-2 rounded-lg border p-3">
                <span className="rounded bg-muted px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
                  {artifactKindLabel(source.kind)}
                </span>
                <span className="truncate text-sm font-medium">{source.title}</span>
              </div>
            ) : null}
            <ThreadPicker
              value={threadRef === null ? "" : scopedThreadKey(threadRef)}
              disabled={busy}
              onChange={setChosenThreadKey}
            />
            {error ? (
              <p role="alert" className="text-destructive text-xs">
                {error}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={closeArtifactImportDialog} disabled={busy}>
            <T>Cancel</T>
          </Button>
          {threadRef !== null ? (
            <ImportButton
              opensThread={chosenThreadKey !== null}
              threadRef={threadRef}
              source={source}
              busy={busy}
              onBusy={setBusy}
              onError={setError}
            />
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function ThreadPicker({
  value,
  disabled,
  onChange,
}: {
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (threadKey: string) => void;
}) {
  const gt = useGT();
  const threads = useVisibleThreadShells();
  const { environments } = useEnvironments();
  const groups = environments
    .map((environment) => ({
      environment,
      threads: threads
        .filter((thread) => thread.environmentId === environment.environmentId)
        .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    }))
    .filter((group) => group.threads.length > 0);
  if (groups.length === 0 && value === "") {
    return (
      <p className="text-muted-foreground text-sm">
        <T>Open a thread with at least one message to import into it.</T>
      </p>
    );
  }
  return (
    <select
      aria-label={gt`Thread to import into`}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
      className="w-full rounded-md border bg-background px-2 py-1.5 text-sm"
    >
      <option value="" disabled>
        {gt`Choose a thread`}
      </option>
      {groups.map((group) => (
        <optgroup key={group.environment.environmentId} label={group.environment.label}>
          {group.threads.map((thread) => {
            const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
            return (
              <option key={key} value={key}>
                {thread.title}
              </option>
            );
          })}
        </optgroup>
      ))}
    </select>
  );
}

function ImportButton({
  opensThread,
  threadRef,
  source,
  busy,
  onBusy,
  onError,
}: {
  /** Set when the thread was picked here, so the app moves to it. */
  readonly opensThread: boolean;
  readonly threadRef: ScopedThreadRef;
  readonly source: PublicArtifactSource | null;
  readonly busy: boolean;
  readonly onBusy: (busy: boolean) => void;
  readonly onError: (message: string) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const canImport = useAtomValue(
    artifactEnvironment.importArtifact.permissionAtom(threadRef.environmentId),
  );
  const importArtifact = useAtomCommand(artifactEnvironment.importArtifact, {
    reportFailure: false,
  });

  const run = async () => {
    if (!source) return;
    onBusy(true);
    const result = await importArtifact({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, source },
    });
    onBusy(false);
    if (result._tag === "Success") {
      const { head } = result.value;
      useRightPanelStore
        .getState()
        .openArtifact(threadRef, { artifactId: head.id, title: head.latest.title });
      if (opensThread) {
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(threadRef),
        });
      }
      toastManager.add({ title: gt`Artifact imported` });
      closeArtifactImportDialog();
    } else if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      onError(failure instanceof Error ? failure.message : gt`Could not import the artifact.`);
    }
  };

  return (
    <Button size="sm" disabled={!canImport || busy || source === null} onClick={() => void run()}>
      <T>Import</T>
    </Button>
  );
}
