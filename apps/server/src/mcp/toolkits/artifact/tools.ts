import {
  ArtifactEdit,
  ArtifactKind,
  ARTIFACT_MAX_LANGUAGE_LENGTH,
  ARTIFACT_MAX_NOTE_LENGTH,
  ARTIFACT_MAX_TITLE_LENGTH,
} from "@t3tools/contracts/artifact";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ArtifactService from "../../../artifacts/ArtifactService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const ARTIFACT_PUBLISH_DESCRIPTION = [
  "Create or update a persistent, versioned artifact opened beside the chat.",
  "Use this for interactive apps, dashboards, prototypes, diagrams, long documents, or standalone code that the user will view, iterate on, or inspect across turns.",
  "Keep html_render for short one-off inline charts inside a reply.",
  "Kinds: react (TSX/JSX with built-in react, react-dom, Tailwind CSS, lucide-react, recharts, d3; export default function App), html (offline self-contained full-viewport HTML), svg, mermaid, markdown, code.",
  "Pass exactly one of content, path (full-access threads only), or edits (targeted search/replace patches against the latest version).",
  "Pass id + baseVersion when updating an existing artifact so revisions stay in one versioned history.",
].join(" ");

const ArtifactPublishTool = Tool.make("artifact_publish", {
  description: ARTIFACT_PUBLISH_DESCRIPTION,
  parameters: Schema.Struct({
    id: Schema.optional(
      Schema.String.annotate({
        description:
          "Existing artifact slug to update, or omit to create a new artifact from title.",
      }),
    ),
    kind: ArtifactKind,
    title: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(ARTIFACT_MAX_TITLE_LENGTH),
    ),
    language: Schema.optional(
      Schema.String.check(Schema.isMaxLength(ARTIFACT_MAX_LANGUAGE_LENGTH)).annotate({
        description: "Language identifier for kind: 'code' (for example typescript, python, sql).",
      }),
    ),
    note: Schema.optional(
      Schema.String.check(Schema.isMaxLength(ARTIFACT_MAX_NOTE_LENGTH)).annotate({
        description: "Short summary of what changed in this version.",
      }),
    ),
    content: Schema.optional(
      Schema.String.annotate({
        description: "Full source content of the artifact.",
      }),
    ),
    path: Schema.optional(
      Schema.String.annotate({
        description: "Absolute path to a local source file (full-access threads only).",
      }),
    ),
    edits: Schema.optional(
      Schema.Array(ArtifactEdit).annotate({
        description:
          "Ordered search/replace edits applied to the current head of an existing artifact.",
      }),
    ),
    baseVersion: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
        description: "Expected current version when updating an existing artifact.",
      }),
    ),
  }),
  success: Schema.Struct({
    artifact: Schema.Struct({
      id: Schema.String,
      version: Schema.Int,
      kind: ArtifactKind,
      title: Schema.String,
      status: Schema.Literals(["created", "updated"]),
      sizeBytes: Schema.Int,
    }),
    message: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ArtifactService.ArtifactService,
  ],
})
  .annotate(Tool.Title, "Publish Artifact")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ArtifactReadTool = Tool.make("artifact_read", {
  description:
    "List artifacts in this thread (omit id) or read the clean authored source of a specific artifact version (pass id, optional version/offset/limit). Use this before editing an artifact after compaction or a provider switch. Pass threadId to read another thread's artifact, such as one the user referenced; publishing always writes to this thread.",
  parameters: Schema.Struct({
    threadId: Schema.optional(
      ThreadId.annotate({
        description: "Thread that owns the artifact. Defaults to this thread.",
      }),
    ),
    id: Schema.optional(
      Schema.String.annotate({
        description: "Artifact slug to read. Omit to list all visible artifacts in this thread.",
      }),
    ),
    version: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
        description: "Specific version number to read. Defaults to the latest version.",
      }),
    ),
    offset: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
        description: "Byte offset for paginated reads.",
      }),
    ),
    limit: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 512_000 })).annotate({
        description: "Max bytes to return (default 128000).",
      }),
    ),
    includeHidden: Schema.optional(
      Schema.Boolean.annotate({
        description: "When listing artifacts, include hidden ones.",
      }),
    ),
  }),
  success: Schema.Struct({
    artifacts: Schema.optional(
      Schema.Array(
        Schema.Struct({
          id: Schema.String,
          kind: ArtifactKind,
          title: Schema.String,
          latestVersion: Schema.Int,
          versionCount: Schema.Int,
          sizeBytes: Schema.Int,
          hidden: Schema.Boolean,
        }),
      ),
    ),
    source: Schema.optional(
      Schema.Struct({
        id: Schema.String,
        version: Schema.Int,
        kind: ArtifactKind,
        title: Schema.String,
        language: Schema.optional(Schema.String),
        content: Schema.String,
        totalBytes: Schema.Int,
        offset: Schema.Int,
        truncated: Schema.Boolean,
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ArtifactService.ArtifactService,
  ],
})
  .annotate(Tool.Title, "Read Artifact")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ArtifactToolkit = Toolkit.make(ArtifactPublishTool, ArtifactReadTool);
