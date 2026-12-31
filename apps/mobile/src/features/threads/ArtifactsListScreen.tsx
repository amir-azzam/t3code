import { useAtomValue } from "@effect/atom-react";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { artifactKindLabel } from "@t3tools/client-runtime/state/artifacts";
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
      input: { includeHidden: false, limit: 100 },
    }),
  );
  const artifacts = AsyncResult.isSuccess(listResult) ? listResult.value.artifacts : [];

  return (
    <View className="flex-1 bg-background">
      <AppBar title={gt`Artifacts`} onBack={() => navigation.goBack()} />
      {artifacts.length === 0 ? (
        <View className="flex-1 items-center justify-center p-6">
          <Text className="text-sm font-medium text-foreground">{gt`No artifacts yet`}</Text>
          <Text className="mt-1 text-center text-xs text-muted-foreground">
            {gt`Ask an agent to build a React app, chart, or diagram as an artifact.`}
          </Text>
        </View>
      ) : (
        <ScrollView className="flex-1" contentContainerClassName="gap-2 p-4">
          {artifacts.map((head) => (
            <Pressable
              key={`${head.threadId}:${head.id}`}
              onPress={() =>
                navigation.navigate("ThreadArtifact", {
                  environmentId: String(environmentId),
                  threadId: String(head.threadId),
                  artifactId: String(head.id),
                  title: head.latest.title,
                })
              }
              className="rounded-xl border border-border bg-card px-3.5 py-3 active:opacity-80"
            >
              <View className="flex-row items-center justify-between gap-2">
                <Text numberOfLines={1} className="flex-1 text-sm font-semibold text-foreground">
                  {head.latest.title}
                </Text>
                <Text className="text-xs text-muted-foreground">
                  {`${artifactKindLabel(head.latest.kind)} · v${head.latest.version}`}
                </Text>
              </View>
              <Text numberOfLines={1} className="mt-1 text-xs text-muted-foreground">
                {head.threadTitle || head.id}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      )}
    </View>
  );
}
