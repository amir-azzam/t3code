import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import type { AccessEnvironment } from "@t3tools/client-runtime/access-matrix";
import {
  artifactKindLabel,
  createSharedArtifactsAtom,
  type SharedArtifact,
} from "@t3tools/client-runtime/state/artifacts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { artifactEnvironment } from "../../state/artifacts";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { environmentSession } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { MatrixListRow } from "./components/EnvironmentMatrix";
import { SettingsSection } from "./components/SettingsSection";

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
  const gt = useGT();
  const navigation = useNavigation();
  const { environments } = props;
  const { artifacts, failed } = useAtomValue(
    sharedArtifactsAtom(environments.map(({ environmentId }) => environmentId)),
  );
  const revokeShare = useAtomCommand(artifactEnvironment.revokeShare, { reportFailure: false });
  if (artifacts.length === 0 && failed.length === 0) return null;

  const line = (artifact: SharedArtifact) => {
    const expires = new Date(artifact.expiresAt).toLocaleDateString();
    const detail = `${artifactKindLabel(artifact.kind)} · ${gt`v${artifact.version} · expires ${expires}`}`;
    return environments.length > 1 ? `${artifact.environmentLabel} · ${detail}` : detail;
  };
  const stopSharing = async ({ environmentId, shareId }: SharedArtifact) => {
    const result = await revokeShare({ environmentId, input: { shareId } });
    if (result._tag === "Success") readAgain(environmentId);
    else Dialog.alert(gt`Could not stop sharing.`);
  };
  const open = (artifact: SharedArtifact) => {
    Dialog.alert(artifact.title, line(artifact), [
      { text: gt`Close`, style: "cancel" },
      {
        text: gt`Open artifact`,
        onPress: () =>
          navigation.navigate("ThreadArtifact", {
            environmentId: String(artifact.environmentId),
            threadId: String(artifact.threadId),
            artifactId: String(artifact.artifactId),
            title: artifact.title,
            version: artifact.version,
          }),
      },
      ...(artifact.canStop
        ? [
            {
              text: gt`Stop sharing`,
              style: "destructive" as const,
              onPress: () => void stopSharing(artifact),
            },
          ]
        : []),
    ]);
  };

  return (
    <SettingsSection separated title={gt`Shared artifacts`}>
      {artifacts.map((artifact) => (
        <MatrixListRow
          key={artifact.key}
          leading={
            <SymbolView
              name="doc.text"
              size={22}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
          }
          title={artifact.title}
          note={{ tone: "muted", text: line(artifact) }}
          oneLine
          chevron
          onPress={() => open(artifact)}
        />
      ))}
      {failed.map((environment) => (
        <MatrixListRow
          key={environment.environmentId}
          leading={
            <SymbolView
              name="exclamationmark.triangle"
              size={22}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
          }
          title={environment.label}
          note={{ tone: "muted", text: gt`Couldn't load shared artifacts` }}
          oneLine
          chevron
          onPress={() => readAgain(environment.environmentId)}
        />
      ))}
    </SettingsSection>
  );
}
