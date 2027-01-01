import { artifactKindLabel } from "@t3tools/client-runtime/state/artifacts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import type { DetailRoutes } from "../../routes.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";

export function ArtifactTimelineCard(props: {
  readonly environmentId: EnvironmentId;
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
}) {
  const colors = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const item = props.projectedItem.item;
  if (item.type !== "artifact") return null;

  return (
    <Pressable
      onPress={() =>
        navigation.navigate("Artifact", {
          environmentId: props.environmentId,
          threadId: item.threadId,
          artifactId: item.artifactId,
          version: item.version,
          title: item.artifactTitle,
        })
      }
    >
      <View
        layout={{
          padding: 12,
          gap: 4,
          borderWidth: 1,
        }}
        style={{
          background: colors.cardAlt,
          borderColor: colors.border,
          cornerRadius: 12,
        }}
      >
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <Text
            color={colors.foreground}
            fontSize={14}
            fontWeight="medium"
            layout={{ flex: 1 }}
            numberOfLines={1}
          >
            {item.artifactTitle}
          </Text>
          <Text color={colors.muted} fontSize={12}>{`v${item.version}`}</Text>
        </View>
        <Text color={colors.muted} fontSize={12} numberOfLines={1}>
          {item.note ?? artifactKindLabel(item.kind)}
        </Text>
      </View>
    </Pressable>
  );
}
