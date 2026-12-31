import { useAtomValue } from "@effect/atom-react";
import { artifactKindLabel } from "@t3tools/client-runtime/state/artifacts";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { ScrollView, Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { artifactEnvironment } from "../../state/artifacts.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";

export function ArtifactsListScreen() {
  const m = useMessages();
  const colors = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const params = useRoute().params as DetailRoutes["ArtifactsList"];

  const listResult = useAtomValue(
    artifactEnvironment.subscribeEnvironmentList({
      environmentId: params.environmentId,
      input: { includeHidden: false, limit: 100 },
    }),
  );
  const artifacts = AsyncResult.isSuccess(listResult) ? listResult.value.artifacts : [];

  if (artifacts.length === 0) {
    return (
      <View
        layout={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 6 }}
        style={{ background: colors.screen }}
      >
        <Text color={colors.foreground} fontSize={15} fontWeight="semibold">
          {m(msg("No artifacts yet"))}
        </Text>
        <Text color={colors.muted} fontSize={13}>
          {m(msg("Ask an agent to build a React app, chart, or diagram as an artifact."))}
        </Text>
      </View>
    );
  }

  return (
    <ScrollView layout={{ flex: 1 }} style={{ background: colors.screen }}>
      <View layout={{ padding: 14, gap: 8 }}>
        {artifacts.map((head) => (
          <Pressable
            key={`${head.threadId}:${head.id}`}
            onPress={() =>
              navigation.navigate("Artifact", {
                environmentId: params.environmentId,
                threadId: head.threadId,
                artifactId: head.id,
                title: head.latest.title,
              })
            }
          >
            <View
              layout={{
                paddingLeft: 14,
                paddingRight: 14,
                paddingTop: 12,
                paddingBottom: 12,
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
                  fontWeight="semibold"
                  numberOfLines={1}
                >
                  {head.latest.title}
                </Text>
                <Text color={colors.muted} fontSize={12}>
                  {`${artifactKindLabel(head.latest.kind)} · v${head.latest.version}`}
                </Text>
              </View>
              <Text color={colors.muted} fontSize={12} numberOfLines={1}>
                {head.threadTitle || head.id}
              </Text>
            </View>
          </Pressable>
        ))}
      </View>
    </ScrollView>
  );
}
