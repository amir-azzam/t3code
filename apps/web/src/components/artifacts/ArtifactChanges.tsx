import { resolveArtifactComparisonRange } from "@t3tools/client-runtime/state/artifacts";
import type { ArtifactVersion } from "@t3tools/contracts/artifact";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { parseUnifiedDiffLines } from "@t3tools/shared/artifact";
import { useGT } from "gt-react";
import { ArrowRightIcon } from "lucide-react";
import { useState } from "react";
import { artifactEnvironment } from "~/state/artifacts";
import { useEnvironmentQuery } from "~/state/query";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../ui/select";

export function ArtifactVersionSelect(props: {
  versions: readonly ArtifactVersion[];
  value: number;
  label: string;
  latest: number;
  onChange: (version: number) => void;
}) {
  const gt = useGT();
  return (
    <Select<number>
      value={props.value}
      onValueChange={(value) => {
        if (value !== null) props.onChange(value);
      }}
    >
      <SelectTrigger size="compact" variant="ghost" aria-label={props.label}>
        <span className="tabular-nums">{`v${props.value}`}</span>
      </SelectTrigger>
      <SelectPopup matchTriggerWidth={false} alignItemWithTrigger={false}>
        {props.versions.map((entry) => (
          <SelectItem key={entry.version} value={entry.version}>
            <span className="flex max-w-64 items-center gap-2 text-xs tabular-nums">
              {`v${entry.version}`}
              {entry.note && <span className="truncate text-muted-foreground">{entry.note}</span>}
              {entry.version === props.latest && (
                <span className="ms-auto text-muted-foreground">{gt`Latest`}</span>
              )}
            </span>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

export function ArtifactChanges(props: {
  versions: readonly ArtifactVersion[];
  selected: ArtifactVersion;
  latest: number;
  threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const [from, setFrom] = useState<number | null>(null);
  const [to, setTo] = useState<number | null>(null);
  const range = resolveArtifactComparisonRange(props.versions, props.selected.version, from, to);
  const diff = useEnvironmentQuery(
    range &&
      artifactEnvironment.diffQuery({
        environmentId: props.threadRef.environmentId,
        input: {
          threadId: props.threadRef.threadId,
          artifactId: props.selected.artifactId,
          ...range,
        },
      }),
  );
  if (!range)
    return (
      <p className="p-4 text-sm text-muted-foreground">{gt`No earlier version to compare.`}</p>
    );
  const data = diff.data;
  const lines = data ? parseUnifiedDiffLines(data.unifiedDiff) : [];
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b px-3 text-xs text-muted-foreground">
        {gt`Compare`}
        <ArtifactVersionSelect
          versions={props.versions}
          latest={props.latest}
          label={gt`From version`}
          value={range.fromVersion}
          onChange={(value) => {
            if (value === range.toVersion) setTo(range.fromVersion);
            setFrom(value);
          }}
        />
        <ArrowRightIcon className="size-3.5" />
        <ArtifactVersionSelect
          versions={props.versions}
          latest={props.latest}
          label={gt`To version`}
          value={range.toVersion}
          onChange={(value) => {
            setFrom(value === range.fromVersion ? range.toVersion : range.fromVersion);
            setTo(value);
          }}
        />
        {data && (
          <div dir="ltr" className="ms-auto flex gap-2 tabular-nums">
            <span className="text-diff-addition">+{data.additions}</span>
            <span className="text-diff-deletion">−{data.deletions}</span>
          </div>
        )}
      </div>
      {diff.error || !data || lines.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">
          {diff.error ?? (!data ? gt`Loading changes...` : gt`These versions are identical.`)}
        </p>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto" dir="ltr">
          <pre className="w-max min-w-full font-mono text-xs leading-5">
            {lines.map((line) => (
              <div
                key={line.position}
                className={
                  line.kind === "addition"
                    ? "bg-diff-addition/12 text-diff-addition"
                    : line.kind === "deletion"
                      ? "bg-diff-deletion/12 text-diff-deletion"
                      : line.kind === "hunk"
                        ? "bg-muted/70 text-muted-foreground"
                        : undefined
                }
              >
                <span
                  aria-hidden
                  className="me-3 inline-grid grid-cols-2 gap-2 px-2 text-right align-top text-muted-foreground tabular-nums select-none"
                >
                  <span className="w-[6ch]">{line.oldLine}</span>
                  <span className="w-[6ch]">{line.newLine}</span>
                </span>
                {line.text}
              </div>
            ))}
          </pre>
        </div>
      )}
    </div>
  );
}
