import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { useState } from "react";
import type { EnvironmentArtifactHead } from "@t3tools/contracts/artifact";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomValue } from "@effect/atom-react";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import {
  artifactKindLabel,
  filterEnvironmentArtifacts,
} from "@t3tools/client-runtime/state/artifacts";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { artifactEnvironment } from "../../state/artifacts";

type ArtifactsListScreenProps = StaticScreenProps<{
  readonly environmentId: string;
}>;

export function ArtifactsListScreen({ route }: ArtifactsListScreenProps) {
  const gt = useGT();
  const navigation = useNavigation();
  const environmentId = EnvironmentId.make(route.params.environmentId);

  const listResult = useAtomValue(
    artifactEnvironment.subscribeEnvironmentList({
      environmentId,
      input: { includeHidden: true, limit: 200 },
    }),
  );
  const all = AsyncResult.isSuccess(listResult) ? listResult.value.artifacts : [];
  const [showHidden, setShowHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canUnhide = useAtomValue(artifactEnvironment.setVisibility.permissionAtom(environmentId));
  const artifacts = filterEnvironmentArtifacts(all, "", showHidden);
  const hasHidden = all.some((head) => head.hiddenAt !== null);
  const setVisibility = useAtomCommand(artifactEnvironment.setVisibility, { reportFailure: false });
  const unhide = async (head: EnvironmentArtifactHead) => {
    if (!canUnhide || busy) return;
    setBusy(true);
    setError(null);
    const input = { threadId: head.threadId, artifactId: head.id, hidden: false };
    const result = await setVisibility({ environmentId, input });
    setBusy(false);
    if (result._tag !== "Success") setError(gt`Could not unhide the artifact.`);
  };

  return (
    <View className="flex-1 bg-screen">
      <AppBar title={gt`Artifacts`} onBack={() => navigation.goBack()} />
      {hasHidden && (
        <View className="flex-row items-center justify-between px-4 py-2">
          <Text className="text-sm text-foreground">{gt`Show hidden`}</Text>
          <ThemedSwitch
            value={showHidden}
            accessibilityLabel={gt`Show hidden`}
            onValueChange={setShowHidden}
          />
        </View>
      )}
      {error && <Text className="px-4 text-sm text-danger-foreground">{error}</Text>}
      {all.length === 0 && AsyncResult.isSuccess(listResult) ? (
        <View className="flex-1 items-center justify-center p-6">
          <Text className="text-sm font-medium text-foreground">{gt`No artifacts yet`}</Text>
          <Text className="mt-1 text-center text-xs text-foreground-muted">
            {gt`Ask an agent to build a React app, chart, or diagram as an artifact.`}
          </Text>
        </View>
      ) : (
        <ScrollView className="flex-1" contentContainerClassName="gap-2 p-4">
          {artifacts.map((head) => (
            <View
              key={`${head.threadId}:${head.id}`}
              className="flex-row items-center gap-2 rounded-xl border border-border bg-surface px-3"
            >
              <Pressable
                onPress={() =>
                  navigation.navigate("ThreadArtifact", {
                    environmentId: String(environmentId),
                    threadId: String(head.threadId),
                    artifactId: String(head.id),
                    title: head.latest.title,
                  })
                }
                className="flex-1 py-3 active:opacity-80"
              >
                <View className="flex-row items-center justify-between gap-2">
                  <Text numberOfLines={1} className="flex-1 text-sm font-semibold text-foreground">
                    {head.latest.title}
                  </Text>
                  <Text className="text-xs text-foreground-muted">
                    {`${artifactKindLabel(head.latest.kind)} · v${head.latest.version}`}
                  </Text>
                </View>
                <Text numberOfLines={1} className="mt-1 text-xs text-foreground-muted">
                  {head.threadTitle || head.id}
                </Text>
              </Pressable>
              {head.hiddenAt !== null &&
                (canUnhide ? (
                  <Pressable disabled={busy} className="py-3" onPress={() => void unhide(head)}>
                    <Text className="text-sm font-medium text-foreground">{gt`Unhide`}</Text>
                  </Pressable>
                ) : (
                  <Text className="text-xs text-foreground-muted">{gt`Hidden`}</Text>
                ))}
            </View>
          ))}
        </ScrollView>
      )}
    </View>
  );
}
