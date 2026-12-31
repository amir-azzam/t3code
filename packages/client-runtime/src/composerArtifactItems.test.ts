import { ArtifactId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentArtifactHead } from "@t3tools/contracts/artifact";
import { describe, expect, it } from "vite-plus/test";

import { matchComposerArtifactItems } from "./composerArtifactItems.ts";

const current = ThreadId.make("thread-current");

const head = (
  threadId: ThreadId,
  id: string,
  title: string,
  hiddenAt: string | null = null,
): EnvironmentArtifactHead => ({
  id: ArtifactId.make(id),
  threadId,
  threadTitle: "Finance review",
  versionCount: 1,
  hiddenAt,
  latest: {
    artifactId: ArtifactId.make(id),
    version: 1,
    kind: "react",
    title,
    sourceAttachmentId: "source",
    vendorLibs: [],
    sizeBytes: 1,
    sourceThreadId: threadId,
    runId: null,
    anchorRunId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
  },
});

describe("matchComposerArtifactItems", () => {
  const other = ThreadId.make("thread-other");
  const own = head(current, "notes", "Release notes");
  const environmentArtifacts = [
    head(other, "quarterly-revenue", "Quarterly revenue dashboard"),
    own,
    head(other, "secret", "Hidden chart", "2026-01-02T00:00:00.000Z"),
  ];
  const match = (query: string) =>
    matchComposerArtifactItems({
      threadArtifacts: [own],
      environmentArtifacts,
      currentThreadId: current,
      query,
    }).map((entry) => entry.head.id);

  it("lists this thread first, once each, without hidden artifacts", () => {
    expect(match("")).toEqual(["notes", "quarterly-revenue"]);
  });

  it("reads a dash as a space and matches the other thread's title", () => {
    expect(match("revenue-dash")).toEqual(["quarterly-revenue"]);
    expect(match("finance-rev")).toEqual(["quarterly-revenue"]);
    expect(match("mut")).toEqual([]);
  });
});
