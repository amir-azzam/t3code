import { ArtifactKindIcon } from "~/components/artifacts/ArtifactKindIcon";
import { artifactKindLabel } from "@t3tools/client-runtime/state/artifacts";
import type { ArtifactContextRecord } from "@t3tools/contracts/composerContext";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { useRightPanelStore } from "~/rightPanelStore";
import { textDirection } from "~/textDirection";
import { ContextChip, ContextChipLabel } from "./ContextChip";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

/** Chip for a referenced artifact, in the composer and in sent messages. Opens it in its thread. */
export function ArtifactContextChip(props: {
  record: ArtifactContextRecord;
  copyMarkdown?: string;
}) {
  const gt = useGT();
  const { environmentId, threadId, artifactId, artifactKind, artifactVersion, title } =
    props.record;
  return (
    <SharedTooltipTrigger
      render={
        <ContextChip
          kind="artifact"
          aria-label={gt`Artifact, ${{ title }}, v${{ version: artifactVersion }}`}
          data-markdown-copy={props.copyMarkdown}
          className="no-underline"
          render={
            <Link
              to="/$environmentId/$threadId"
              params={{ environmentId, threadId }}
              onClick={() =>
                useRightPanelStore
                  .getState()
                  .openArtifact(
                    { environmentId, threadId },
                    { artifactId, title, version: artifactVersion },
                  )
              }
              draggable={false}
            />
          }
        >
          <ArtifactKindIcon kind={artifactKind} />
          <ContextChipLabel dir={textDirection(title)}>{title}</ContextChipLabel>
          <span className="shrink-0 text-muted-foreground tabular-nums">{`v${artifactVersion}`}</span>
        </ContextChip>
      }
      label={`${artifactKindLabel(artifactKind)} · v${artifactVersion}`}
    />
  );
}
