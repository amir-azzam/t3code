import { describe, expect, it } from "vite-plus/test";
import { ArtifactId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ArtifactHead } from "@t3tools/contracts/artifact";
import {
  assembleArtifactDocument,
  dismissArtifactProactiveOpen,
  jumpToLatestArtifactVersion,
  previousArtifactVersion,
  readArtifactPublishToolOutput,
  reopenArtifact,
  resolveArtifactView,
  selectArtifactVersion,
  shouldAutoOpenArtifact,
} from "./artifacts.ts";

function makeHead(id: string, version: number, hiddenAt: string | null = null): ArtifactHead {
  const threadId = ThreadId.make("thread-1");
  return {
    id: ArtifactId.make(id),
    threadId,
    versionCount: version,
    hiddenAt,
    latest: {
      artifactId: ArtifactId.make(id),
      version,
      kind: "react",
      title: "Dashboard",
      sourceAttachmentId: `att-src-${version}`,
      documentAttachmentId: `att-doc-${version}`,
      vendorLibs: ["react"],
      sizeBytes: 1024,
      sourceThreadId: threadId,
      runId: null,
      anchorRunId: null,
      createdAt: `2026-12-30T00:00:0${version}.000Z`,
    },
  };
}

describe("client-runtime/state/artifacts", () => {
  it("tracks follow-latest vs pinned version and newerVersionAvailable pill", () => {
    const headV2 = makeHead("dash", 2);
    const initial = resolveArtifactView(headV2, undefined);
    expect(initial.selectedVersion).toBe(2);
    expect(initial.isPinnedToOlder).toBe(false);
    expect(initial.newerVersionAvailable).toBeNull();

    const pinned = selectArtifactVersion(undefined, 1, 2);
    const resolvedPinned = resolveArtifactView(makeHead("dash", 3), pinned);
    expect(resolvedPinned.selectedVersion).toBe(1);
    expect(resolvedPinned.isPinnedToOlder).toBe(true);
    expect(resolvedPinned.newerVersionAvailable).toBe(3);

    const jumped = jumpToLatestArtifactVersion(pinned);
    expect(resolveArtifactView(makeHead("dash", 3), jumped).selectedVersion).toBe(3);
  });

  it("respects dismissal memory for proactive auto-open", () => {
    const v1 = makeHead("dash", 1);
    expect(shouldAutoOpenArtifact({ previousHeads: [], nextHead: v1, selection: undefined })).toBe(
      true,
    );
    const dismissed = dismissArtifactProactiveOpen(undefined);
    expect(shouldAutoOpenArtifact({ previousHeads: [], nextHead: v1, selection: dismissed })).toBe(
      false,
    );
    expect(
      shouldAutoOpenArtifact({
        previousHeads: [],
        nextHead: v1,
        selection: reopenArtifact(dismissed),
      }),
    ).toBe(true);
    expect(
      shouldAutoOpenArtifact({
        previousHeads: [v1],
        nextHead: makeHead("dash", 2),
        selection: undefined,
      }),
    ).toBe(false);
  });

  it("finds previous version for diffing", () => {
    const versions = [makeHead("dash", 1).latest, makeHead("dash", 3).latest];
    expect(previousArtifactVersion(versions, 3)).toBe(1);
    expect(previousArtifactVersion(versions, 1)).toBeNull();
  });

  it("assembles shell HTML with host-origin cached vendor chunks once per hash", async () => {
    let fetches = 0;
    const fetcher = {
      fetchText: async () => {
        fetches += 1;
        return "window.__T3_MODS__={react:{}};";
      },
    };
    const doc = {
      threadId: ThreadId.make("thread-1"),
      artifactId: ArtifactId.make("dash"),
      version: 1,
      kind: "react" as const,
      title: "Dash",
      shellHtml: "<html><!--T3_ARTIFACT_VENDOR:react--></html>",
      vendorAssets: [
        {
          lib: "react" as const,
          hash: "abc123456789",
          url: "/api/artifact-runtime/abc123456789/react.js",
        },
      ],
    };

    const html1 = await assembleArtifactDocument({
      document: doc,
      resolveUrl: (u) => `https://host.test${u}`,
      fetcher,
    });
    const html2 = await assembleArtifactDocument({
      document: doc,
      resolveUrl: (u) => `https://host.test${u}`,
      fetcher,
    });
    expect(html1).toContain("<script>window.__T3_MODS__={react:{}};</script>");
    expect(html2).toBe(html1);
    expect(fetches).toBe(1);
  });

  it("parses artifact_publish tool outputs safely", () => {
    const parsed = readArtifactPublishToolOutput({
      artifact: {
        id: "sales-dash",
        version: 2,
        kind: "react",
        title: "Sales Dashboard",
        status: "updated",
        sizeBytes: 2400,
      },
    });
    expect(parsed?.id).toBe("sales-dash");
    expect(parsed?.version).toBe(2);
    expect(readArtifactPublishToolOutput({ other: true })).toBeNull();
  });
});
