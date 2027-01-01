import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../../rpc/atomRegistry";

export interface ArtifactImportRequest {
  readonly id: number;
  /** A share link from a deep link, shown before anything is fetched. */
  readonly initialUrl: string;
}

export const artifactImportDialogAtom = Atom.make<ArtifactImportRequest | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("artifact:import-dialog"),
);

let requestId = 0;

export function openArtifactImportDialog(initialUrl = ""): void {
  appAtomRegistry.set(artifactImportDialogAtom, { id: ++requestId, initialUrl });
}

export function closeArtifactImportDialog(): void {
  appAtomRegistry.set(artifactImportDialogAtom, null);
}
