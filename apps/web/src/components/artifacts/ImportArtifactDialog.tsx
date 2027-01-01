import { useAtomValue } from "@effect/atom-react";
import {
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
import { useEffect, useRef, useState } from "react";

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
import { ArtifactKindIcon } from "./ArtifactKindIcon";
import { Label } from "../ui/label";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
} from "../ui/select";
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

  const [version, setVersion] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel any outstanding public link request when the dialog closes
  useEffect(() => () => pending.current?.abort(), []);
  const reset = () => {
    pending.current?.abort();
    setLoading(false);
    setError(null);
    setSource(null);
    setVersion(null);
  };
  const load = async (file?: File) => {
    reset();
    if (!file && !parseArtifactShareUrl(url)) {
      setError(gt`Paste a shared artifact link.`);
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    try {
      if (file) {
        const next = parsePublicArtifactFile(await file.text());
        if (!controller.signal.aborted) {
          setSource(next);
          if (!next) setError(gt`This file is not an exported artifact.`);
        }
      } else {
        const artifact = await fetchSharedArtifactPayload(url, controller.signal);
        if (!controller.signal.aborted) {
          setSource(toPublicArtifactSource(artifact));
          setVersion(artifact.version);
        }
      }
    } catch {
      if (!controller.signal.aborted)
        setError(file ? gt`This file is not an exported artifact.` : gt`This link is unavailable`);
    }
    if (!controller.signal.aborted) setLoading(false);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) closeArtifactImportDialog();
      }}
    >
      <DialogPopup className="max-w-[440px]">
        <DialogHeader>
          <DialogTitle>
            <T>Import artifact</T>
          </DialogTitle>
          <DialogDescription>
            <T>Creates an independent copy in this thread.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            {source ? (
              <div className="flex items-center gap-2 rounded-lg border px-3 py-2">
                <ArtifactKindIcon kind={source.kind} />
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{source.title}</span>
                {version !== null && (
                  <span className="text-xs text-muted-foreground tabular-nums">{`v${version}`}</span>
                )}
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={busy}
                  onClick={reset}
                >{gt`Change`}</Button>
              </div>
            ) : (
              <>
                <form
                  className="flex items-center gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void load();
                  }}
                >
                  <Input
                    dir="ltr"
                    aria-label={gt`Share link`}
                    placeholder={gt`Share link`}
                    value={url}
                    onChange={(event) => {
                      reset();
                      setUrl(event.target.value);
                    }}
                  />
                  <Button
                    type="submit"
                    size="sm"
                    variant="outline"
                    disabled={loading || !url.trim()}
                  >{gt`Load`}</Button>
                </form>
                <input
                  ref={fileInput}
                  hidden
                  type="file"
                  accept=".json,application/json"
                  aria-label={gt`Artifact file`}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) void load(file);
                  }}
                />
                <div>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => fileInput.current?.click()}
                  >{gt`Choose a file`}</Button>
                </div>
              </>
            )}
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
  const selected = parseScopedThreadKey(value);
  const title = threads.find(
    (thread) => thread.environmentId === selected?.environmentId && thread.id === selected.threadId,
  )?.title;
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
    <div className="flex flex-col gap-2">
      <Label htmlFor="artifact-import-thread">{gt`Thread to import into`}</Label>
      <Select<string>
        value={value || null}
        disabled={disabled}
        onValueChange={(key) => {
          if (key) onChange(key);
        }}
      >
        <SelectTrigger id="artifact-import-thread" size="sm">
          <span className="truncate">{title ?? gt`Choose a thread`}</span>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {groups.map((group) => (
            <SelectGroup key={group.environment.environmentId}>
              <SelectGroupLabel>{group.environment.label}</SelectGroupLabel>
              {group.threads.map((thread) => {
                const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
                return (
                  <SelectItem key={key} value={key}>
                    <span className="block truncate">{thread.title}</span>
                  </SelectItem>
                );
              })}
            </SelectGroup>
          ))}
        </SelectPopup>
      </Select>
    </div>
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
