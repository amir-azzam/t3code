import { useAtomValue } from "@effect/atom-react";
import { artifactKindLabel } from "@t3tools/client-runtime/state/artifacts";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import type { ArtifactShareRecord } from "@t3tools/contracts/artifactShare";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useRightPanelStore } from "~/rightPanelStore";
import { artifactEnvironment } from "~/state/artifacts";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { textDirection } from "~/textDirection";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** The environment's artifacts with a public link that still works, each with the way to end it. */
export function SharedArtifactsSettings({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.artifactShares === true,
  );
  const { data, error, refresh } = useEnvironmentQuery(
    supported ? artifactEnvironment.listSharesQuery({ environmentId, input: {} }) : null,
  );
  if (error === null && !data?.shares.length) return null;
  return (
    <SettingsSection {...searchableSetting("shared-artifacts")}>
      {error === null ? null : (
        <SettingsRow title={<span className="text-destructive">{error}</span>} />
      )}
      {(error === null ? data?.shares : null)?.map((share) => (
        <SettingsRow
          key={share.shareId}
          title={
            <Link
              to="/$environmentId/$threadId"
              params={{ environmentId, threadId: share.threadId }}
              onClick={() =>
                useRightPanelStore
                  .getState()
                  .openArtifact(
                    { environmentId, threadId: share.threadId },
                    { artifactId: share.artifactId, title: share.title, version: share.version },
                  )
              }
              dir={textDirection(share.title)}
              className="underline-offset-2 hover:underline"
            >
              {share.title}
            </Link>
          }
          description={gt`${artifactKindLabel(share.kind)} · v${share.version} · expires ${new Date(share.expiresAt).toLocaleDateString()}`}
          control={
            <StopArtifactSharingButton
              environmentId={environmentId}
              shareId={share.shareId}
              onStopped={refresh}
            />
          }
        />
      ))}
    </SettingsSection>
  );
}

function StopArtifactSharingButton({
  environmentId,
  shareId,
  onStopped,
}: {
  readonly environmentId: EnvironmentId;
  readonly shareId: ArtifactShareRecord["shareId"];
  readonly onStopped: () => void;
}) {
  const gt = useGT();
  const canRevoke = useAtomValue(artifactEnvironment.revokeShare.permissionAtom(environmentId));
  const revokeShare = useAtomCommand(artifactEnvironment.revokeShare, { reportFailure: false });
  const [stopping, setStopping] = useState(false);
  return (
    <Button
      size="xs"
      variant="ghost-muted"
      disabled={stopping || !canRevoke}
      onClick={async () => {
        setStopping(true);
        const result = await revokeShare({ environmentId, input: { shareId } });
        setStopping(false);
        if (result._tag === "Success") onStopped();
        else if (!isAtomCommandInterrupted(result)) {
          toastManager.add({ type: "error", title: gt`Could not stop sharing.` });
        }
      }}
    >
      <T>Stop sharing</T>
    </Button>
  );
}
