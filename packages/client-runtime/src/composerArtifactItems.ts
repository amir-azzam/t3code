import type { ArtifactHead, EnvironmentArtifactHead } from "@t3tools/contracts/artifact";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

import { artifactKindLabel } from "./state/artifacts.ts";

const COMPOSER_ARTIFACT_RESULT_LIMIT = 12;

export interface ComposerArtifactMatch {
  readonly head: ArtifactHead;
  /** Null for an artifact of the current thread. */
  readonly threadTitle: string | null;
}

// An artifact query is one word, so `-` stands for the space in a title.
const normalize = (value: string) => value.toLowerCase().replace(/[-_\s]+/g, " ");

/** The `&` menu: this thread's artifacts first, then recent ones from the environment. */
export function matchComposerArtifactItems(input: {
  readonly threadArtifacts: ReadonlyArray<ArtifactHead>;
  readonly environmentArtifacts: ReadonlyArray<EnvironmentArtifactHead>;
  readonly currentThreadId: ThreadId | null;
  readonly query: string;
}): ReadonlyArray<ComposerArtifactMatch> {
  const query = normalize(input.query);
  const candidates: ReadonlyArray<ComposerArtifactMatch> = [
    ...input.threadArtifacts.map((head) => ({ head, threadTitle: null })),
    ...input.environmentArtifacts.map((head) => ({
      head,
      threadTitle: head.threadId === input.currentThreadId ? null : head.threadTitle,
    })),
  ];
  const seen = new Set<string>();
  const matches: Array<ComposerArtifactMatch> = [];
  for (const candidate of candidates) {
    const { head, threadTitle } = candidate;
    const key = `${head.threadId}\0${head.id}`;
    if (head.hiddenAt !== null || seen.has(key)) continue;
    seen.add(key);
    const matched = [
      head.latest.title,
      head.id,
      head.latest.kind,
      artifactKindLabel(head.latest.kind),
      threadTitle ?? "",
    ].some((value) => normalize(value).includes(query));
    if (!matched) continue;
    matches.push(candidate);
    if (matches.length === COMPOSER_ARTIFACT_RESULT_LIMIT) break;
  }
  return matches;
}

/** What one `&` menu row shows, and the artifact its chip will name. */
export function composerArtifactItem(
  { head, threadTitle }: ComposerArtifactMatch,
  environmentId: EnvironmentId,
  currentThreadLabel: string,
) {
  const { kind, title, version } = head.latest;
  return {
    id: `artifact:${head.threadId}:${head.id}`,
    label: title,
    description: `${artifactKindLabel(kind)} · v${version} · ${threadTitle ?? currentThreadLabel}`,
    artifact: {
      environmentId,
      threadId: head.threadId,
      artifactId: head.id,
      version,
      kind,
      title,
    },
  };
}
