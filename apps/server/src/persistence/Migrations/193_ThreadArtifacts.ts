import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Stores thread-scoped versioned artifacts independently from tool-call outputs so revisions
// survive StepRetention, support 1-click Restore and Hide/Unhide, and isolate forked threads.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS orchestration_v2_projection_artifact_versions (
      thread_id TEXT NOT NULL,
      artifact_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      language TEXT,
      note TEXT,
      source_attachment_id TEXT NOT NULL,
      document_attachment_id TEXT,
      vendor_libs_json TEXT NOT NULL DEFAULT '[]',
      size_bytes INTEGER NOT NULL,
      source_thread_id TEXT NOT NULL,
      run_id TEXT,
      anchor_run_id TEXT,
      restored_from_version INTEGER,
      created_at TEXT NOT NULL,
      created_seq INTEGER NOT NULL,
      PRIMARY KEY (thread_id, artifact_id, version)
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_artifact_versions_thread_seq_idx
    ON orchestration_v2_projection_artifact_versions(thread_id, created_seq)
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_artifact_versions_thread_anchor_idx
    ON orchestration_v2_projection_artifact_versions(thread_id, anchor_run_id)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS orchestration_v2_projection_artifact_visibility (
      thread_id TEXT NOT NULL,
      artifact_id TEXT NOT NULL,
      hidden_at TEXT,
      updated_seq INTEGER NOT NULL,
      PRIMARY KEY (thread_id, artifact_id)
    )
  `;
});
