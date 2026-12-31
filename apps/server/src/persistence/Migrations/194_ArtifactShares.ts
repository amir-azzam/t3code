import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// One public share per artifact. The link token is derived from share_id, so no secret is stored.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS artifact_shares (
      share_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      artifact_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      UNIQUE (thread_id, artifact_id)
    )
  `;
});
