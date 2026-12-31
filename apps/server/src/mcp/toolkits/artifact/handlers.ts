import type { ArtifactError } from "@t3tools/contracts/artifact";
import { ArtifactId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as ArtifactService from "../../../artifacts/ArtifactService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller, readThread } from "../../threadAccess.ts";
import { ArtifactToolkit } from "./tools.ts";

function toFailure(error: ArtifactError): OrchestratorMcpFailure {
  const code =
    error.code === "capability_denied"
      ? "capability_denied"
      : error.code === "not_found" ||
          error.code === "invalid_request" ||
          error.code === "compile_error" ||
          error.code === "version_conflict"
        ? "invalid_request"
        : "orchestration_error";
  return new OrchestratorMcpFailure({ code, message: error.message });
}

const handlers = {
  artifact_publish: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "artifact_publish");
      const { limits } = yield* loadCaller();
      const artifacts = yield* ArtifactService.ArtifactService;
      const result = yield* artifacts
        .publish({
          threadId: thread.threadId,
          id: input.id,
          kind: input.kind,
          title: input.title,
          language: input.language,
          note: input.note,
          content: input.content,
          path: input.path,
          edits: input.edits,
          baseVersion: input.baseVersion,
          runId: null,
          allowLocalPath: limits.runtimeMode === "full-access",
        })
        .pipe(Effect.mapError(toFailure));

      return {
        artifact: {
          id: result.head.id,
          version: result.head.latest.version,
          kind: result.head.latest.kind,
          title: result.head.latest.title,
          status: result.status,
          sizeBytes: result.head.latest.sizeBytes,
        },
        message:
          result.status === "created"
            ? `Published artifact "${result.head.latest.title}" (${result.head.id}) v${result.head.latest.version}. It is open in the Artifacts panel beside the chat.`
            : `Updated artifact "${result.head.latest.title}" (${result.head.id}) to v${result.head.latest.version}.`,
      };
    }),
  ),
  artifact_read: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "artifact_read");
      const artifacts = yield* ArtifactService.ArtifactService;
      const threadId = input.threadId ?? thread.threadId;
      // Another thread's artifact needs the same access as reading that thread.
      if (threadId !== thread.threadId) yield* readThread(threadId);
      if (input.id === undefined) {
        const listed = yield* artifacts
          .list({
            threadId,
            ...(input.includeHidden !== undefined ? { includeHidden: input.includeHidden } : {}),
          })
          .pipe(Effect.mapError(toFailure));
        return {
          artifacts: listed.artifacts.map((head) => ({
            id: head.id,
            kind: head.latest.kind,
            title: head.latest.title,
            latestVersion: head.latest.version,
            versionCount: head.versionCount,
            sizeBytes: head.latest.sizeBytes,
            hidden: head.hiddenAt !== null,
          })),
        };
      }
      const source = yield* artifacts
        .readSource({
          threadId,
          artifactId: ArtifactId.make(input.id),
          ...(input.version !== undefined ? { version: input.version } : {}),
          ...(input.offset !== undefined ? { offset: input.offset } : {}),
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
        })
        .pipe(Effect.mapError(toFailure));
      return {
        source: {
          id: source.artifactId,
          version: source.version,
          kind: source.kind,
          title: source.title,
          ...(source.language !== undefined ? { language: source.language } : {}),
          content: source.content,
          totalBytes: source.totalBytes,
          offset: source.offset,
          truncated: source.truncated,
        },
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof ArtifactToolkit.tools>;

export const layer = McpToolAccess.toLayer(ArtifactToolkit, handlers);
