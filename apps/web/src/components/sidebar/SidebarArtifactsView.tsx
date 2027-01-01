import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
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
import { ArtifactKindIcon } from "../artifacts/ArtifactKindIcon";
import { toastManager } from "../ui/toast";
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
      ) : null}
    </SidebarHeaderIconButton>
  );
}

export function SidebarArtifactsList(props: {
  readonly environmentId: EnvironmentId | null;
  readonly artifacts: ReadonlyArray<EnvironmentArtifactHead>;
  readonly searchQuery: string;
  readonly activeThreadRef: ScopedThreadRef | null;
  readonly onClearSearch: () => void;
  readonly activeArtifactId: string | null;
  readonly onClose: () => void;
  readonly onSelectArtifact: (ref: ScopedThreadRef, artifactId: string, title: string) => void;
}) {
  const gt = useGT();
  const [showHidden, setShowHidden] = useState(false);
  const setVisibility = useAtomCommand(artifactEnvironment.setVisibility, {
    reportFailure: false,
  });

  const canUnhide = useAtomValue(
    artifactEnvironment.setVisibility.permissionAtom(props.environmentId),
  );
  const [pending, setPending] = useState<EnvironmentArtifactHead | null>(null);
  const open = async (head: EnvironmentArtifactHead) => {
    if (!props.environmentId) return;
    if (head.hiddenAt !== null) {
      if (!canUnhide || pending) return;
      setPending(head);
      const result = await setVisibility({
        environmentId: props.environmentId,
        input: { threadId: head.threadId, artifactId: head.id, hidden: false },
      });
      setPending(null);
      if (result._tag !== "Success") {
        toastManager.add({ title: gt`Failed to update artifact visibility` });
        return;
      }
    }
    props.onSelectArtifact(
      scopeThreadRef(props.environmentId, head.threadId),
      head.id,
      head.latest.title,
    );
  };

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
          <span className="text-xs tabular-nums text-sidebar-muted-foreground">
            {filtered.length}
          </span>
        </div>
        {hiddenCount > 0 ? (
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            aria-pressed={showHidden}
            onClick={() => setShowHidden((prev) => !prev)}
          >
            {showHidden ? <EyeOffIcon className="size-3.5" /> : <EyeIcon className="size-3.5" />}
            {gt`Show hidden`}
          </Button>
        ) : null}
      </div>

      {filtered.length === 0 ? (
        <div className="flex flex-col items-center gap-1.5 px-3 py-8 text-center text-xs text-sidebar-muted-foreground">
          <LayersIcon className="size-5 opacity-60" />
          <span className="font-medium text-sidebar-foreground">
            {props.searchQuery.trim().length > 0 ? gt`No matching artifacts` : gt`No artifacts yet`}
          </span>
          {props.searchQuery.trim() ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={props.onClearSearch}
            >{gt`Clear search`}</Button>
          ) : (
            <span className="text-2xs">
              {gt`Ask an agent to build a React app, chart, or diagram as an artifact.`}
            </span>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-1">
          {filtered.map((head) => {
            const isHidden = head.hiddenAt !== null;
            const isSelected =
              props.activeThreadRef?.environmentId === props.environmentId &&
              props.activeThreadRef?.threadId === head.threadId &&
              props.activeArtifactId === head.id;
            const disabled = isHidden && (!canUnhide || pending !== null);
            return (
              <div
                key={`${head.threadId}:${head.id}`}
                className={cn(
                  "group flex h-12 items-center gap-2 rounded-md px-2 transition-colors hover:bg-sidebar-row-hover",
                  isSelected && "bg-sidebar-row-selected",
                  isHidden && "opacity-65",
                )}
              >
                <button
                  type="button"
                  className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 text-start disabled:cursor-default"
                  aria-current={isSelected || undefined}
                  disabled={disabled}
                  onClick={() => void open(head)}
                >
                  <ArtifactKindIcon kind={head.latest.kind} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-sidebar-foreground">
                        {head.latest.title}
                      </span>
                      <span className="shrink-0 text-2xs text-sidebar-muted-foreground tabular-nums">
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
                    disabled={disabled}
                    onClick={() => void open(head)}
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
