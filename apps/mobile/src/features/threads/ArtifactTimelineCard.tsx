import { useNavigation } from "@react-navigation/native";
import { artifactKindLabel } from "@t3tools/client-runtime/state/artifacts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";

export function ArtifactTimelineCard(props: {
  readonly environmentId: EnvironmentId;
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const item = props.projectedItem.item;
  if (item.type !== "artifact") return null;

  return (
    <Pressable
      onPress={() =>
        navigation.navigate("ThreadArtifact", {
          environmentId: props.environmentId,
          threadId: item.threadId,
          artifactId: item.artifactId,
          title: item.artifactTitle,
        })
      }
      className="mx-4 mb-3 rounded-xl border border-border bg-surface px-3.5 py-2.5"
    >
      <View className="flex-row items-center justify-between gap-2">
        <Text numberOfLines={1} className="flex-1 text-sm font-medium text-foreground">
          {item.artifactTitle}
        </Text>
        <Text className="rounded bg-surface-subtle px-1.5 py-0.5 text-xs text-foreground-muted">
          {`v${item.version}`}
        </Text>
      </View>
      <Text numberOfLines={1} className="mt-1 text-xs text-foreground-muted">
        {item.note
          ? `${artifactKindLabel(item.kind)} · ${item.note}`
          : `${artifactKindLabel(item.kind)} · ${gt`Tap to open artifact`}`}
      </Text>
    </Pressable>
  );
}
