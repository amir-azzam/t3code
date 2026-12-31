import type { ArtifactVendorAssetRef, ArtifactVendorLib } from "@t3tools/contracts/artifact";
import * as Effect from "effect/Effect";

export interface ArtifactVendorBundle {
  readonly lib: ArtifactVendorLib;
  readonly hash: string;
  readonly code: string;
}

let cachedBundlesPromise: Promise<
  Readonly<Record<ArtifactVendorLib, ArtifactVendorBundle>>
> | null = null;

function loadVendorBundles(): Promise<Readonly<Record<ArtifactVendorLib, ArtifactVendorBundle>>> {
  if (cachedBundlesPromise === null) {
    cachedBundlesPromise = import("./runtimeAssets.generated.ts").then(
      (module) => module.ARTIFACT_VENDOR_BUNDLES,
    );
  }
  return cachedBundlesPromise;
}

export const ARTIFACT_RUNTIME_ROUTE_PREFIX = "/api/artifact-runtime";

function artifactRuntimeUrl(lib: ArtifactVendorLib, hash: string): string {
  return `${ARTIFACT_RUNTIME_ROUTE_PREFIX}/${hash}/${lib}.js`;
}

export const getArtifactVendorAssetRefs = Effect.fn("ArtifactRuntimeAssets.getRefs")(function* (
  libs: ReadonlyArray<ArtifactVendorLib>,
) {
  const bundles = yield* Effect.promise(() => loadVendorBundles());
  return libs.map((lib): ArtifactVendorAssetRef => ({
    lib,
    hash: bundles[lib].hash,
    url: artifactRuntimeUrl(lib, bundles[lib].hash),
  }));
});

export const getArtifactVendorBundleByHash = Effect.fn("ArtifactRuntimeAssets.getBundleByHash")(
  function* (hash: string, fileName: string) {
    const lib = fileName.replace(/\.js$/, "") as ArtifactVendorLib;
    const bundles = yield* Effect.promise(() => loadVendorBundles());
    const bundle = bundles[lib];
    if (bundle === undefined || bundle.hash !== hash) {
      return null;
    }
    return bundle;
  },
);

export const getArtifactVendorCodeMap = Effect.fn("ArtifactRuntimeAssets.getCodeMap")(function* (
  libs: ReadonlyArray<ArtifactVendorLib>,
) {
  const bundles = yield* Effect.promise(() => loadVendorBundles());
  const map: Partial<Record<ArtifactVendorLib, string>> = {};
  for (const lib of libs) {
    map[lib] = bundles[lib].code;
  }
  return map;
});
