import { ArtifactKindIcon } from "~/components/artifacts/ArtifactKindIcon";
import { artifactKindLabel } from "@t3tools/client-runtime/state/artifacts";
import type { ArtifactKind } from "@t3tools/contracts/artifact";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { useRightPanelStore } from "~/rightPanelStore";

export function ArtifactTimelineCard(props: {
  readonly threadRef: ScopedThreadRef;
  readonly artifactId: string;
  readonly title: string;
  readonly kind: ArtifactKind;
  readonly version: number;
  readonly note?: string | undefined;
}) {
  const handleOpen = () => {
    useRightPanelStore.getState().openArtifact(props.threadRef, {
      artifactId: props.artifactId,
      title: props.title,
      version: props.version,
    });
  };

  return (
    <button
      type="button"
      onClick={handleOpen}
      className="flex w-full max-w-md items-center gap-2.5 rounded-lg border bg-card px-3 py-2 text-left transition-colors hover:bg-accent/40"
    >
      <ArtifactKindIcon kind={props.kind} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm font-medium text-foreground">{props.title}</span>
          <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">
            {`v${props.version}`}
          </span>
        </div>
        <div className="truncate text-xs text-muted-foreground">
          {props.note || artifactKindLabel(props.kind)}
        </div>
      </div>
    </button>
  );
}
