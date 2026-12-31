import { useAtomValue } from "@effect/atom-react";
import {
  artifactKindLabel,
  fetchSharedArtifactPayload,
  parseArtifactShareUrl,
  toPublicArtifactSource,
} from "@t3tools/client-runtime/state/artifacts";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { PublicArtifactSource } from "@t3tools/contracts/artifactShare";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { artifactEnvironment } from "../../state/artifacts.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { MatrixListRow } from "../settings/EnvironmentMatrix.tsx";

interface Target {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

/** Copies an artifact someone shared into one of this user's threads. */
export function ImportArtifactScreen() {
  const url = (useRoute().params as DetailRoutes["ImportArtifact"])?.url ?? "";
  // A second link replaces what the first one loaded.
  return <ImportArtifactForm key={url} initialUrl={url} />;
}

function ImportArtifactForm({ initialUrl }: { readonly initialUrl: string }) {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const [url, setUrl] = useState(initialUrl);
  const [source, setSource] = useState<PublicArtifactSource | null>(null);
  const [pickedEnvironmentId, setEnvironmentId] = useState<EnvironmentId | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const threads = useAtomValue(environmentThreadShells.visibleThreadShellsAtom);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const environments = [...presentations]
    .filter(([environmentId]) => threads.some((thread) => thread.environmentId === environmentId))
    .map(([environmentId, presentation]) => ({
      environmentId,
      label: presentation.entry.target.label,
    }));
  const environmentId = pickedEnvironmentId ?? environments[0]?.environmentId ?? null;
  const environmentThreads = threads.filter((thread) => thread.environmentId === environmentId);
  environmentThreads.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  // Nothing is fetched until the user asks: the link names a server this app may not know.
  const load = async () => {
    if (parseArtifactShareUrl(url) === null) {
      setError(m(msg("Paste a shared artifact link.")));
      return;
    }
    setBusy(true);
    setError(null);
    const next = await fetchSharedArtifactPayload(url).then(toPublicArtifactSource, () => null);
    setBusy(false);
    setSource(next);
    if (next === null) setError(m(msg("This shared artifact is not available.")));
  };

  const run = async () => {
    if (!source || !target) return;
    setBusy(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      artifactEnvironment.importArtifact,
      { environmentId: target.environmentId, input: { threadId: target.threadId, source } },
      { reportFailure: false },
    );
    setBusy(false);
    if (result._tag === "Success") {
      const { head } = result.value;
      navigation.replace("Artifact", {
        environmentId: target.environmentId,
        threadId: target.threadId,
        artifactId: head.id,
        title: head.latest.title,
      });
    } else if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(
        failure instanceof Error ? failure.message : m(msg("Could not import the artifact.")),
      );
    }
  };

  return (
    <ScrollPage lazy gap={12} paddingHorizontal={16} paddingTop={16} paddingBottom={32}>
      <View
        layout={{ paddingHorizontal: 12 }}
        style={{ background: theme.inputBackground, cornerRadius: 12 }}
      >
        <TextInput
          layout={{ height: 48 }}
          placeholder={m(msg("Share link"))}
          defaultValue={initialUrl}
          onTextChanged={({ text }) => {
            setUrl(text);
            setSource(null);
          }}
        />
      </View>
      <Button label={m(msg("Preview"))} disabled={busy || url === ""} onPress={() => void load()} />
      {source ? (
        <View layout={{ gap: 4, padding: 12 }}>
          <Text color={theme.foreground} fontSize={15} fontWeight="medium">
            {source.title}
          </Text>
          <Text color={theme.muted} fontSize={12}>
            {artifactKindLabel(source.kind)}
          </Text>
        </View>
      ) : null}
      {error ? (
        <Text color={theme.danger} fontSize={13}>
          {error}
        </Text>
      ) : null}
      {target ? (
        <ImportButton target={target} disabled={busy || source === null} onPress={run} />
      ) : null}
      {environments.length > 1
        ? environments.map((environment) => (
            <Button
              key={environment.environmentId}
              label={environment.label}
              compact
              tone={environment.environmentId === environmentId ? "primary" : "secondary"}
              onPress={() => {
                setEnvironmentId(environment.environmentId);
                setTarget(null);
              }}
            />
          ))
        : null}
      <Text color={theme.muted} fontSize={12}>
        {environments.length === 0
          ? m(msg("Open a thread with at least one message to import into it."))
          : m(msg("Thread to import into"))}
      </Text>
      {environmentThreads.map((thread) => (
        <MatrixListRow
          key={thread.id}
          leading={
            <Icon
              name={target?.threadId === thread.id ? "checkmark.circle" : "circle"}
              size={22}
              color={theme.iconMuted}
            />
          }
          title={thread.title}
          oneLine
          onPress={() => setTarget({ environmentId: thread.environmentId, threadId: thread.id })}
        />
      ))}
    </ScrollPage>
  );
}

function ImportButton({
  target,
  disabled,
  onPress,
}: {
  readonly target: Target;
  readonly disabled: boolean;
  readonly onPress: () => Promise<void>;
}) {
  const m = useMessages();
  const canImport = useAtomValue(
    artifactEnvironment.importArtifact.permissionAtom(target.environmentId),
  );
  return (
    <Button
      label={m(msg("Import"))}
      tone="primary"
      fullWidth
      disabled={disabled || !canImport}
      onPress={() => void onPress()}
    />
  );
}
