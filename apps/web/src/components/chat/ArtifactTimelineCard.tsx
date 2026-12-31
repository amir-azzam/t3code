import { artifactKindLabel } from "@t3tools/client-runtime/state/artifacts";
import type { ArtifactKind } from "@t3tools/contracts/artifact";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { LayersIcon } from "lucide-react";

import { useRightPanelStore } from "~/rightPanelStore";

export function ArtifactTimelineCard(props: {
  readonly threadRef: ScopedThreadRef;
  readonly artifactId: string;
  readonly title: string;
  readonly kind: ArtifactKind;
  readonly version: number;
  readonly note?: string | undefined;
}) {
  const gt = useGT();
  const handleOpen = () => {
    useRightPanelStore.getState().openArtifact(props.threadRef, {
      artifactId: props.artifactId,
      title: props.title,
    });
  };

  return (
    <button
      type="button"
      onClick={handleOpen}
      className="flex w-full max-w-md items-center gap-3 rounded-xl border bg-card px-3.5 py-2.5 text-left transition-colors hover:bg-accent/40"
    >
      <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground">
        <LayersIcon className="size-4" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm font-medium text-foreground">{props.title}</span>
          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-3xs font-medium text-muted-foreground">
            {`v${props.version}`}
          </span>
        </div>
        <div className="truncate text-xs text-muted-foreground">
          {props.note
            ? `${artifactKindLabel(props.kind)} · ${props.note}`
            : `${artifactKindLabel(props.kind)} · ${gt`Click to open artifact`}`}
        </div>
      </div>
    </button>
  );
}
