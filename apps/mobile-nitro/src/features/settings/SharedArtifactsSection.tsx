import { useAtomValue } from "@effect/atom-react";
import type { AccessEnvironment } from "@t3tools/client-runtime/access-matrix";
import {
  artifactKindLabel,
  createSharedArtifactsAtom,
  type SharedArtifact,
} from "@t3tools/client-runtime/state/artifacts";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { artifactEnvironment } from "../../state/artifacts.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { useTheme } from "../../ui/theme.ts";
import { showAlert } from "../../ui/uikit.ts";
import { MatrixListRow } from "./EnvironmentMatrix.tsx";

const sharedArtifactsAtom = createSharedArtifactsAtom({
  presentationsAtom: environmentPresentations.presentationsAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
  listShares: artifactEnvironment.listSharesQuery,
});

const readAgain = (environmentId: EnvironmentId) =>
  appAtomRegistry.refresh(artifactEnvironment.listSharesQuery({ environmentId, input: {} }));

/** The artifacts with a public link that still works, on every environment in view. */
export function SharedArtifactsSection(props: {
  readonly environments: ReadonlyArray<AccessEnvironment>;
}) {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { environments } = props;
  const { artifacts, failed } = useAtomValue(
    sharedArtifactsAtom(environments.map(({ environmentId }) => environmentId)),
  );
  if (artifacts.length === 0 && failed.length === 0) return null;

  const line = (artifact: SharedArtifact) => {
    const expires = new Date(artifact.expiresAt).toLocaleDateString();
    const detail = `${artifactKindLabel(artifact.kind)} · ${m(msg`v${{ version: artifact.version }} · expires ${{ expires }}`)}`;
    return environments.length > 1 ? `${artifact.environmentLabel} · ${detail}` : detail;
  };
  const open = async (artifact: SharedArtifact) => {
    const { environmentId, shareId } = artifact;
    const pressed = await showAlert(artifact.title, line(artifact), [
      { title: m(msg("Close")), style: "cancel" },
      { title: m(msg("Open artifact")) },
      ...(artifact.canStop
        ? [{ title: m(msg("Stop sharing")), style: "destructive" as const }]
        : []),
    ]);
    if (pressed === 1) {
      navigation.navigate("Artifact", {
        environmentId,
        threadId: artifact.threadId,
        artifactId: artifact.artifactId,
        title: artifact.title,
        version: artifact.version,
      });
    } else if (pressed === 2) {
      const result = await runAtomCommand(
        appAtomRegistry,
        artifactEnvironment.revokeShare,
        { environmentId, input: { shareId } },
        { reportFailure: false },
      );
      if (result._tag === "Success") readAgain(environmentId);
      else await showAlert(m(msg("Could not stop sharing.")), "", [{ title: m(msg("Close")) }]);
    }
  };

  return (
    <GroupedSection separated title={m(msg("Shared artifacts"))}>
      {artifacts.map((artifact) => (
        <MatrixListRow
          key={artifact.key}
          leading={<Icon name="doc.text" size={22} color={theme.iconMuted} />}
          title={artifact.title}
          note={{ tone: "muted", text: line(artifact) }}
          oneLine
          chevron
          onPress={() => void open(artifact)}
        />
      ))}
      {failed.map((environment) => (
        <MatrixListRow
          key={environment.environmentId}
          leading={<Icon name="exclamationmark.triangle" size={22} color={theme.iconMuted} />}
          title={environment.label}
          note={{ tone: "muted", text: m(msg("Couldn't load shared artifacts")) }}
          oneLine
          chevron
          onPress={() => readAgain(environment.environmentId)}
        />
      ))}
    </GroupedSection>
  );
}
