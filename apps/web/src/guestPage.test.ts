import { describe, expect, it } from "vite-plus/test";

import { isSessionlessPath } from "./guestPage";

describe("isSessionlessPath", () => {
  it("isolates every spelling of a link page the router would match", () => {
    for (const path of ["/shared-artifact", "/SHARED-ARTIFACT", "/Shared-Artifact/", "/GUEST"]) {
      expect(isSessionlessPath(path), path).toBe(true);
    }
    for (const path of ["/", "/guests", "/shared-artifact/extra"]) {
      expect(isSessionlessPath(path), path).toBe(false);
    }
  });
});
