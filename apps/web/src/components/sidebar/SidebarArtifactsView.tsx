import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  artifactKindLabel,
  countUnseenArtifacts,
  filterEnvironmentArtifacts,
  latestArtifactTimestamp,
} from "@t3tools/client-runtime/state/artifacts";
import type {
  EnvironmentArtifactHead,
  EnvironmentArtifactsListResult,
} from "@t3tools/contracts/artifact";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react";
import { ArrowLeftIcon, EyeIcon, EyeOffIcon, LayersIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { artifactEnvironment } from "~/state/artifacts";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";

const EMPTY_ENV_ARTIFACTS_ATOM = Atom.make<
  AsyncResult.AsyncResult<EnvironmentArtifactsListResult, unknown>
>(AsyncResult.initial());

export interface SidebarEnvironmentArtifactsState {
  readonly artifacts: ReadonlyArray<EnvironmentArtifactHead>;
  readonly visibleCount: number;
  readonly unseenCount: number;
  readonly lastSeenAt: string | null;
  readonly markSeen: () => void;
}

/**
 * Subscribes to live environment-wide artifacts for the sidebar icon badge and artifacts view.
 */
export function useSidebarEnvironmentArtifacts(
  environmentId: EnvironmentId | null,
  isViewingArtifacts: boolean,
): SidebarEnvironmentArtifactsState {
  const result = useAtomValue(
    environmentId !== null
      ? artifactEnvironment.subscribeEnvironmentList({
          environmentId,
          input: { includeHidden: true, limit: 100 },
        })
      : EMPTY_ENV_ARTIFACTS_ATOM,
  );
  const artifacts: ReadonlyArray<EnvironmentArtifactHead> = AsyncResult.isSuccess(result)
    ? result.value.artifacts
    : [];
  const newestAt = latestArtifactTimestamp(artifacts);
  const [seenBaseline, setSeenBaseline] = useState<{
    readonly envId: EnvironmentId | null;
    readonly initialized: boolean;
    readonly timestamp: string | null;
  }>({ envId: environmentId, initialized: false, timestamp: null });

  if (
    AsyncResult.isSuccess(result) &&
    (seenBaseline.envId !== environmentId ||
      !seenBaseline.initialized ||
      (isViewingArtifacts && newestAt !== seenBaseline.timestamp))
  ) {
    setSeenBaseline({ envId: environmentId, initialized: true, timestamp: newestAt });
  }

  const effectiveLastSeen =
    seenBaseline.envId === environmentId && seenBaseline.initialized
      ? seenBaseline.timestamp
      : newestAt;
  const visibleCount = artifacts.filter((head) => head.hiddenAt === null).length;
  const unseenCount = isViewingArtifacts ? 0 : countUnseenArtifacts(artifacts, effectiveLastSeen);

  return {
    artifacts,
    visibleCount,
    unseenCount,
    lastSeenAt: effectiveLastSeen,
    markSeen: () =>
      setSeenBaseline({ envId: environmentId, initialized: true, timestamp: newestAt }),
  };
}

export function SidebarArtifactsButton(props: {
  readonly active: boolean;
  readonly visibleCount: number;
  readonly unseenCount: number;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const label =
    props.unseenCount > 0
      ? gt`Artifacts (${{ count: props.unseenCount }} new)`
      : props.visibleCount > 0
        ? gt`Artifacts (${{ count: props.visibleCount }})`
        : gt`Artifacts`;

  return (
    <SidebarHeaderIconButton
      label={label}
      tooltip={label}
      isActive={props.active}
      aria-pressed={props.active}
      onClick={props.onToggle}
    >
      <LayersIcon />
      {props.unseenCount > 0 ? (
        <span
          aria-hidden
          className="pointer-events-none absolute top-1 right-1 size-2 rounded-full bg-primary ring-2 ring-sidebar"
        />
      ) : props.visibleCount > 0 ? (
        <span
          aria-hidden
          className="pointer-events-none absolute -top-0.5 -right-0.5 flex min-w-3.5 items-center justify-center rounded-full bg-muted px-1 text-3xs leading-3.5 font-medium text-foreground ring-1 ring-sidebar"
        >
          {props.visibleCount > 99 ? "99+" : props.visibleCount}
        </span>
      ) : null}
    </SidebarHeaderIconButton>
  );
}

export function SidebarArtifactsList(props: {
  readonly environmentId: EnvironmentId | null;
  readonly artifacts: ReadonlyArray<EnvironmentArtifactHead>;
  readonly searchQuery: string;
  readonly activeArtifactId: string | null;
  readonly onClose: () => void;
  readonly onSelectArtifact: (ref: ScopedThreadRef, artifactId: string, title: string) => void;
}) {
  const gt = useGT();
  const [showHidden, setShowHidden] = useState(false);
  const setVisibility = useAtomCommand(artifactEnvironment.setVisibility, {
    reportFailure: false,
  });

  const hiddenCount = props.artifacts.filter((head) => head.hiddenAt !== null).length;
  const filtered = filterEnvironmentArtifacts(props.artifacts, props.searchQuery, showHidden);

  return (
    <div className="flex flex-col gap-2 px-1">
      <div className="flex items-center justify-between gap-2 px-1 pt-0.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Back to threads`}
            onClick={props.onClose}
          >
            <ArrowLeftIcon className="size-3.5" />
          </Button>
          <span className="truncate text-xs font-semibold text-sidebar-foreground">
            {gt`Artifacts`}
          </span>
          <span className="rounded-full bg-sidebar-row-selected px-1.5 py-0.5 text-3xs font-medium text-sidebar-muted-foreground">
            {filtered.length}
          </span>
        </div>
        {hiddenCount > 0 ? (
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            onClick={() => setShowHidden((prev) => !prev)}
          >
            {showHidden ? (
              <>
                <EyeOffIcon className="mr-1 size-3" />
                {gt`Hide hidden`}
              </>
            ) : (
              <>
                <EyeIcon className="mr-1 size-3" />
                {gt`Hidden (${{ count: hiddenCount }})`}
              </>
            )}
          </Button>
        ) : null}
      </div>

      {filtered.length === 0 ? (
        <div className="flex flex-col items-center gap-1.5 px-3 py-8 text-center text-xs text-sidebar-muted-foreground">
          <LayersIcon className="size-5 opacity-60" />
          <span className="font-medium text-sidebar-foreground">
            {props.searchQuery.trim().length > 0 ? gt`No matching artifacts` : gt`No artifacts yet`}
          </span>
          <span className="text-2xs">
            {gt`Ask an agent to build a React app, chart, or diagram as an artifact.`}
          </span>
        </div>
      ) : (
        <div className="flex flex-col gap-1">
          {filtered.map((head) => {
            const isHidden = head.hiddenAt !== null;
            const isSelected = props.activeArtifactId === head.id;
            return (
              <div
                key={`${head.threadId}:${head.id}`}
                className={cn(
                  "group flex items-start gap-2 rounded-md border border-transparent px-2 py-2 transition-colors hover:bg-sidebar-row-hover",
                  isSelected && "border-sidebar-border bg-sidebar-row-selected",
                  isHidden && "opacity-65",
                )}
              >
                <button
                  type="button"
                  className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 text-left"
                  onClick={() => {
                    if (props.environmentId === null) return;
                    const ref = scopeThreadRef(props.environmentId, head.threadId);
                    if (isHidden) {
                      void setVisibility({
                        environmentId: props.environmentId,
                        input: { threadId: head.threadId, artifactId: head.id, hidden: false },
                      }).then((res) => {
                        if (res._tag === "Success") {
                          props.onSelectArtifact(ref, head.id, head.latest.title);
                        }
                      });
                      return;
                    }
                    props.onSelectArtifact(ref, head.id, head.latest.title);
                  }}
                >
                  <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded bg-sidebar-row-selected text-sidebar-foreground">
                    <LayersIcon className="size-3.5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-sidebar-foreground">
                        {head.latest.title}
                      </span>
                      <span className="shrink-0 rounded bg-sidebar-row-selected px-1 py-0.5 text-3xs font-medium text-sidebar-muted-foreground">
                        {artifactKindLabel(head.latest.kind)}
                      </span>
                      <span className="shrink-0 text-3xs text-sidebar-muted-foreground">
                        {`v${head.latest.version}`}
                      </span>
                    </span>
                    <span className="mt-0.5 block truncate text-2xs text-sidebar-muted-foreground">
                      {head.threadTitle || head.id}
                    </span>
                  </span>
                </button>
                {isHidden && props.environmentId !== null ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-muted"
                    onClick={() => {
                      if (props.environmentId === null) return;
                      const ref = scopeThreadRef(props.environmentId, head.threadId);
                      void setVisibility({
                        environmentId: props.environmentId,
                        input: { threadId: head.threadId, artifactId: head.id, hidden: false },
                      }).then((res) => {
                        if (res._tag === "Success") {
                          useRightPanelStore.getState().openArtifact(ref, {
                            artifactId: head.id,
                            title: head.latest.title,
                          });
                        }
                      });
                    }}
                  >
                    {gt`Unhide`}
                  </Button>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
