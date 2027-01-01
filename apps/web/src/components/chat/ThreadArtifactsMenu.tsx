import { ArtifactKindIcon } from "~/components/artifacts/ArtifactKindIcon";
import { useAtomValue } from "@effect/atom-react";
import { artifactKindLabel, shouldAutoOpenArtifact } from "@t3tools/client-runtime/state/artifacts";
import type { ArtifactHead } from "@t3tools/contracts/artifact";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react";
import { LayersIcon } from "lucide-react";
import { useEffect, useRef } from "react";

import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { useRightPanelStore } from "~/rightPanelStore";
import { artifactEnvironment } from "~/state/artifacts";
import { useAtomCommand } from "~/state/use-atom-command";

/**
 * Subscribes to the thread's live artifact heads, proactively opens newly published artifacts in
 * the right panel, and renders a header menu to reopen or unhide any artifact in the thread.
 */
export function ThreadArtifactsMenu(props: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const canUnhide = useAtomValue(
    artifactEnvironment.setVisibility.permissionAtom(props.threadRef.environmentId),
  );
  const setArtifactVisibility = useAtomCommand(artifactEnvironment.setVisibility, {
    reportFailure: false,
  });
  const listResult = useAtomValue(
    artifactEnvironment.subscribeList({
      environmentId: props.threadRef.environmentId,
      input: { threadId: props.threadRef.threadId, includeHidden: true },
    }),
  );

  const heads: ReadonlyArray<ArtifactHead> = AsyncResult.isSuccess(listResult)
    ? listResult.value.artifacts
    : [];
  const previousHeadsRef = useRef<ReadonlyArray<ArtifactHead> | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- proactively opens a newly published artifact in the right panel store
  useEffect(() => {
    if (!AsyncResult.isSuccess(listResult)) return;
    const prev = previousHeadsRef.current;
    previousHeadsRef.current = listResult.value.artifacts;
    if (prev === null) return;
    for (const nextHead of listResult.value.artifacts) {
      if (shouldAutoOpenArtifact({ previousHeads: prev, nextHead })) {
        useRightPanelStore.getState().openArtifactProactive(props.threadRef, {
          artifactId: nextHead.id,
          title: nextHead.latest.title,
        });
      }
    }
  }, [listResult, props.threadRef]);

  if (heads.length === 0) return null;

  const visibleHeads = heads.filter((head) => head.hiddenAt === null);
  const hiddenHeads = heads.filter((head) => head.hiddenAt !== null);

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button size="xs" variant="ghost" title={gt`Thread artifacts`}>
            <LayersIcon className="mr-1 size-3.5" />
            <span>{visibleHeads.length > 0 ? visibleHeads.length : heads.length}</span>
          </Button>
        }
      />
      <MenuPopup align="end">
        {visibleHeads.map((head) => (
          <MenuItem
            key={head.id}
            onClick={() =>
              useRightPanelStore.getState().openArtifact(props.threadRef, {
                artifactId: head.id,
                title: head.latest.title,
              })
            }
          >
            <ArtifactKindIcon kind={head.latest.kind} />
            <span className="truncate">{head.latest.title}</span>
            <span className="ml-auto pl-3 text-xs text-muted-foreground">
              {`${artifactKindLabel(head.latest.kind)} · v${head.latest.version}`}
            </span>
          </MenuItem>
        ))}
        {hiddenHeads.map((head) => (
          <MenuItem
            disabled={!canUnhide}
            key={`hidden:${head.id}`}
            onClick={() => {
              void setArtifactVisibility({
                environmentId: props.threadRef.environmentId,
                input: {
                  threadId: props.threadRef.threadId,
                  artifactId: head.id,
                  hidden: false,
                },
              }).then((result) => {
                if (result._tag === "Success") {
                  useRightPanelStore.getState().openArtifact(props.threadRef, {
                    artifactId: head.id,
                    title: head.latest.title,
                  });
                }
              });
            }}
          >
            <ArtifactKindIcon kind={head.latest.kind} />
            <span className="truncate text-muted-foreground">{gt`Unhide ${head.latest.title}`}</span>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}
