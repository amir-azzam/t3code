import { createArtifactEnvironmentAtoms } from "@t3tools/client-runtime/state/artifacts";

import { connectionAtomRuntime } from "../connection/runtime.ts";

/** Thread artifact streams, queries, and mutations shared across clients. */
export const artifactEnvironment = createArtifactEnvironmentAtoms(connectionAtomRuntime);
