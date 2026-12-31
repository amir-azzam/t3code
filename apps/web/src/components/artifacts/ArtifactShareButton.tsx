import { useAtomValue } from "@effect/atom-react";
import { findArtifactShare } from "@t3tools/client-runtime/state/artifacts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ArtifactShareReach, ArtifactShareUrl } from "@t3tools/contracts/artifactShare";
import type { ArtifactId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg, T, useGT, useMessages } from "gt-react";
import { CheckIcon, CopyIcon, Share2Icon } from "lucide-react";
import { useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { artifactEnvironment } from "~/state/artifacts";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

const REACH_LABELS: Record<ArtifactShareReach, string> = {
  connect: msg("Public"),
  tailnet: msg("Tailnet"),
  lan: msg("Local network"),
  local: msg("This device"),
};

interface ArtifactShareProps {
  readonly threadRef: ScopedThreadRef;
  readonly artifactId: ArtifactId;
  /** The version on screen, which a new or updated link serves. */
  readonly version: number;
}

export function ArtifactShareButton(props: ArtifactShareProps) {
  const gt = useGT();
  const canShare = useAtomValue(
    artifactEnvironment.createShare.permissionAtom(props.threadRef.environmentId),
  );
  if (!canShare) return null;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button size="icon-xs" variant="ghost" title={gt`Share`} aria-label={gt`Share`}>
            <Share2Icon className="size-3.5" />
          </Button>
        }
      />
      <PopoverPopup align="end" width="lg">
        <ArtifactSharePanel {...props} />
      </PopoverPopup>
    </Popover>
  );
}

function ArtifactSharePanel({ threadRef, artifactId, version }: ArtifactShareProps) {
  const gt = useGT();
  const m = useMessages();
  const shares = useEnvironmentQuery(
    artifactEnvironment.listSharesQuery({ environmentId: threadRef.environmentId, input: {} }),
  );
  const createShare = useAtomCommand(artifactEnvironment.createShare, { reportFailure: false });
  const revokeShare = useAtomCommand(artifactEnvironment.revokeShare, { reportFailure: false });
  const canRevoke = useAtomValue(
    artifactEnvironment.revokeShare.permissionAtom(threadRef.environmentId),
  );
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const [urls, setUrls] = useState<ReadonlyArray<ArtifactShareUrl>>([]);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const share = findArtifactShare(shares.data?.shares ?? [], threadRef.threadId, artifactId);

  const copy = (url: string) => {
    setCopiedUrl(url);
    copyToClipboard(url);
  };

  // Creating is an upsert: an existing link keeps its address.
  const publish = async (sharedVersion: number) => {
    setBusy(true);
    setError(null);
    const result = await createShare({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, artifactId, version: sharedVersion },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setUrls(result.value.urls);
      const best = result.value.urls[0];
      if (best) copy(best.url);
      shares.refresh();
    } else if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(failure instanceof Error ? failure.message : gt`Could not share the artifact.`);
    }
  };

  const stop = async () => {
    if (!share) return;
    setBusy(true);
    const result = await revokeShare({
      environmentId: threadRef.environmentId,
      input: { shareId: share.shareId },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setUrls([]);
      shares.refresh();
    } else if (!isAtomCommandInterrupted(result)) {
      setError(gt`Could not stop sharing.`);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <p className="text-muted-foreground text-sm">
        {share
          ? gt`Anyone with the link can read v${share.version}. The link expires ${new Date(share.expiresAt).toLocaleDateString()}.`
          : gt`Anyone with the link can read v${version} for 30 days.`}
      </p>
      {urls.map((entry) => (
        <div key={entry.url} className="flex items-center gap-2">
          <span className="w-24 shrink-0 text-muted-foreground text-xs">
            {m(REACH_LABELS[entry.reach])}
          </span>
          <span className="min-w-0 flex-1 truncate text-xs" data-broadcast-field>
            {entry.url}
          </span>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Copy link`}
            title={gt`Copy link`}
            onClick={() => copy(entry.url)}
          >
            {isCopied && copiedUrl === entry.url ? (
              <CheckIcon className="size-3.5" />
            ) : (
              <CopyIcon className="size-3.5" />
            )}
          </Button>
        </div>
      ))}
      {error ? (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        {share && canRevoke ? (
          <Button size="xs" variant="outline" disabled={busy} onClick={() => void stop()}>
            <T>Stop sharing</T>
          </Button>
        ) : null}
        {share && share.version !== version ? (
          <Button size="xs" variant="outline" disabled={busy} onClick={() => void publish(version)}>
            {gt`Update link to v${version}`}
          </Button>
        ) : null}
        <Button
          size="xs"
          disabled={busy || shares.isPending}
          onClick={() => void publish(share?.version ?? version)}
        >
          {share ? gt`Copy link` : gt`Create link`}
        </Button>
      </div>
    </div>
  );
}
