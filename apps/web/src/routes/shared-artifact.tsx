import { createFileRoute } from "@tanstack/react-router";

import { SharedArtifactPage } from "../components/artifacts/SharedArtifactPage";

export const Route = createFileRoute("/shared-artifact")({
  component: SharedArtifactPage,
});
