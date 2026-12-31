import { useAtomValue } from "@effect/atom-react";
import { StackActions, type StaticScreenProps, useNavigation } from "@react-navigation/native";
import {
  artifactKindLabel,
  fetchSharedArtifactPayload,
  parseArtifactShareUrl,
  toPublicArtifactSource,
} from "@t3tools/client-runtime/state/artifacts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { PublicArtifactSource } from "@t3tools/contracts/artifactShare";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { LegendList } from "@legendapp/list/react-native";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { artifactEnvironment } from "../../state/artifacts";
import { useVisibleThreadShells } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";

type ImportArtifactScreenProps = StaticScreenProps<{ readonly url?: string } | undefined>;

interface Target {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

/** Copies an artifact someone shared into one of this user's threads. */
export function ImportArtifactScreen({ route }: ImportArtifactScreenProps) {
  const url = route.params?.url ?? "";
  // A second link replaces what the first one loaded.
  return <ImportArtifactForm key={url} initialUrl={url} />;
}

function ImportArtifactForm({ initialUrl }: { readonly initialUrl: string }) {
  const gt = useGT();
  const navigation = useNavigation();
  const [url, setUrl] = useState(initialUrl);
  const [source, setSource] = useState<PublicArtifactSource | null>(null);
  const [pickedEnvironmentId, setEnvironmentId] = useState<EnvironmentId | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const threads = useVisibleThreadShells();
  const environments = useEnvironments().environments.filter((environment) =>
    threads.some((thread) => thread.environmentId === environment.environmentId),
  );
  const environmentId = pickedEnvironmentId ?? environments[0]?.environmentId ?? null;
  const environmentThreads = threads.filter((thread) => thread.environmentId === environmentId);
  environmentThreads.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  // Nothing is fetched until the user asks: the link names a server this app may not know.
  const load = async () => {
    if (parseArtifactShareUrl(url) === null) {
      setError(gt`Paste a shared artifact link.`);
      return;
    }
    setBusy(true);
    setError(null);
    const next = await fetchSharedArtifactPayload(url).then(toPublicArtifactSource, () => null);
    setBusy(false);
    setSource(next);
    if (next === null) setError(gt`This shared artifact is not available.`);
  };

  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={gt`Import shared artifact`}
        onClose={() => navigation.goBack()}
        closeAccessibilityLabel={gt`Close`}
      />
      <LegendList
        renderScrollComponent={NativeScrollView}
        data={environmentThreads}
        extraData={target}
        keyExtractor={(thread) => String(thread.id)}
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-2 p-4"
        ListHeaderComponent={
          <View className="gap-3">
            <AppTextInput
              accessibilityLabel={gt`Share link`}
              placeholder={gt`Share link`}
              value={url}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              onChangeText={(value) => {
                setUrl(value);
                setSource(null);
              }}
            />
            <Pressable
              accessibilityRole="button"
              disabled={busy || url === ""}
              onPress={() => void load()}
              className="self-start rounded-md bg-surface-subtle px-3 py-2"
            >
              <Text className="text-sm text-foreground">{gt`Preview`}</Text>
            </Pressable>
            {source ? (
              <View className="rounded-xl border border-border bg-card px-3.5 py-3">
                <Text numberOfLines={1} className="text-sm font-semibold text-foreground">
                  {source.title}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {artifactKindLabel(source.kind)}
                </Text>
              </View>
            ) : null}
            {error ? <Text className="text-sm text-danger">{error}</Text> : null}
            {target ? (
              <ImportButton
                target={target}
                source={source}
                busy={busy}
                onBusy={setBusy}
                onError={setError}
              />
            ) : null}
            {environments.length > 1 ? (
              <View className="flex-row flex-wrap gap-2">
                {environments.map((environment) => (
                  <Pressable
                    key={environment.environmentId}
                    accessibilityRole="button"
                    accessibilityState={{ selected: environment.environmentId === environmentId }}
                    onPress={() => {
                      setEnvironmentId(environment.environmentId);
                      setTarget(null);
                    }}
                    className={`rounded-md px-3 py-2 ${environment.environmentId === environmentId ? "bg-surface-strong" : "bg-surface-subtle"}`}
                  >
                    <Text className="text-xs text-foreground">{environment.label}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            <Text className="text-xs text-foreground-muted">
              {environments.length === 0
                ? gt`Open a thread with at least one message to import into it.`
                : gt`Thread to import into`}
            </Text>
          </View>
        }
        renderItem={({ item }) => {
          const selected =
            target?.environmentId === item.environmentId && target.threadId === item.id;
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected }}
              onPress={() => setTarget({ environmentId: item.environmentId, threadId: item.id })}
              className={`rounded-xl border border-border px-3.5 py-3 ${selected ? "bg-surface-strong" : "bg-card"}`}
            >
              <Text numberOfLines={1} className="text-sm text-foreground">
                {item.title}
              </Text>
            </Pressable>
          );
        }}
      />
    </View>
  );
}

function ImportButton({
  target,
  source,
  busy,
  onBusy,
  onError,
}: {
  readonly target: Target;
  readonly source: PublicArtifactSource | null;
  readonly busy: boolean;
  readonly onBusy: (busy: boolean) => void;
  readonly onError: (message: string) => void;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const canImport = useAtomValue(
    artifactEnvironment.importArtifact.permissionAtom(target.environmentId),
  );
  const importArtifact = useAtomCommand(artifactEnvironment.importArtifact, {
    reportFailure: false,
  });
  const disabled = !canImport || busy || source === null;

  const run = async () => {
    if (!source) return;
    onBusy(true);
    const result = await importArtifact({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, source },
    });
    onBusy(false);
    if (result._tag === "Success") {
      const { head } = result.value;
      navigation.dispatch(
        StackActions.replace("ThreadArtifact", {
          environmentId: String(target.environmentId),
          threadId: String(target.threadId),
          artifactId: String(head.id),
          title: head.latest.title,
        }),
      );
    } else if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      onError(failure instanceof Error ? failure.message : gt`Could not import the artifact.`);
    }
  };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => void run()}
      className={`items-center rounded-md bg-surface-strong px-3 py-3 ${disabled ? "opacity-50" : ""}`}
    >
      <Text className="text-sm font-semibold text-foreground">{gt`Import`}</Text>
    </Pressable>
  );
}
