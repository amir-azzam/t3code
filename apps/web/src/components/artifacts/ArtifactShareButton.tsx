import { useAtomValue } from "@effect/atom-react";
import { findArtifactShare, artifactShareAddresses } from "@t3tools/client-runtime/state/artifacts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ArtifactShareReach } from "@t3tools/contracts/artifactShare";
import type { ArtifactId, ArtifactShareId } from "@t3tools/contracts/baseSchemas";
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
  const { environmentId } = props.threadRef;
  const canShare = useAtomValue(artifactEnvironment.createShare.permissionAtom(environmentId));
  const canRevoke = useAtomValue(artifactEnvironment.revokeShare.permissionAtom(environmentId));
  if (!canShare && !canRevoke) return null;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button size="xs" variant="outline" aria-label={gt`Share`}>
            <Share2Icon className="size-3.5" />
            <span className="hidden @[28rem]:inline">{gt`Share`}</span>
          </Button>
        }
      />
      <PopoverPopup align="end" width="lg">
        <ArtifactSharePanel {...props} canShare={canShare} canRevoke={canRevoke} />
      </PopoverPopup>
    </Popover>
  );
}

function ArtifactSharePanel({
  threadRef,
  artifactId,
  version,
  canShare,
  canRevoke,
}: ArtifactShareProps & { readonly canShare: boolean; readonly canRevoke: boolean }) {
  const gt = useGT();
  const m = useMessages();
  const shares = useEnvironmentQuery(
    artifactEnvironment.listSharesQuery({ environmentId: threadRef.environmentId, input: {} }),
  );
  const createShare = useAtomCommand(artifactEnvironment.createShare, { reportFailure: false });
  const getShareUrls = useAtomCommand(artifactEnvironment.getShareUrls, { reportFailure: false });
  const revokeShare = useAtomCommand(artifactEnvironment.revokeShare, { reportFailure: false });
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const [urls, setUrls] = useState<ReturnType<typeof artifactShareAddresses>>([]);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const share = findArtifactShare(shares.data?.shares ?? [], threadRef.threadId, artifactId);

  const copy = (url: string) => {
    setCopiedUrl(url);
    copyToClipboard(url);
  };

  const showLinks = async (
    request: ReturnType<typeof createShare> | ReturnType<typeof getShareUrls>,
    fallbackError: string,
  ) => {
    setBusy(true);
    setError(null);
    const result = await request;
    setBusy(false);
    shares.refresh();
    if (result._tag === "Success") {
      const addresses = artifactShareAddresses(result.value.urls);
      setUrls(addresses);
      const best = addresses.find((entry) => entry.reach !== "local");
      if (best) copy(best.url);
    } else if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(failure instanceof Error ? failure.message : fallbackError);
    }
  };

  // Publishing sets the version and restarts the 30 days; a live link keeps its address.
  const publish = () =>
    showLinks(
      createShare({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId, artifactId, version },
      }),
      gt`Could not share the artifact.`,
    );

  const copyLink = (shareId: ArtifactShareId) =>
    showLinks(
      getShareUrls({ environmentId: threadRef.environmentId, input: { shareId } }),
      gt`Could not copy the link.`,
    );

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
          ? gt`Link to v${{ version: share.version }} expires ${{ date: new Date(share.expiresAt).toLocaleDateString() }}.`
          : canShare
            ? gt`Share v${{ version }} for 30 days.`
            : gt`This artifact is not shared.`}
      </p>
      {urls.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {urls.some((entry) => entry.reach === "connect")
            ? gt`Anyone with the link can read this version.`
            : urls.some((entry) => entry.reach !== "local")
              ? gt`This link requires network access to the server.`
              : gt`This link works on this device only.`}
        </p>
      )}
      {urls.map((entry) => (
        <div key={entry.url} className="flex items-center gap-2">
          <span className="w-24 shrink-0 text-muted-foreground text-xs">
            {m(REACH_LABELS[entry.reach])}
          </span>
          <span className="min-w-0 flex-1 truncate text-xs" data-broadcast-field>
            {entry.host}
          </span>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={`${gt`Copy link`} · ${entry.host}`}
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
      {error || shares.error ? (
        <p role="alert" className="text-destructive text-xs">
          {error ?? shares.error}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        {share && canRevoke ? (
          <Button size="xs" variant="outline" disabled={busy} onClick={() => void stop()}>
            <T>Stop sharing</T>
          </Button>
        ) : null}
        {share && canShare && share.version !== version ? (
          <Button size="xs" variant="outline" disabled={busy} onClick={() => void publish()}>
            {gt`Update link to v${version}`}
          </Button>
        ) : null}
        {share ? (
          urls.length === 0 && (
            <Button size="xs" disabled={busy} onClick={() => void copyLink(share.shareId)}>
              {gt`Copy v${{ version: share.version }} link`}
            </Button>
          )
        ) : canShare ? (
          <Button size="xs" disabled={busy || !shares.data} onClick={() => void publish()}>
            <T>Create link</T>
          </Button>
        ) : null}
      </div>
    </div>
  );
}
