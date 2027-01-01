import { Switch } from "../../ui/Switch.tsx";
import { useState } from "react";
import type { EnvironmentArtifactHead } from "@t3tools/contracts/artifact";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { appAtomRegistry } from "../../state/registry.ts";
import { useAtomValue } from "@effect/atom-react";
import {
  artifactKindLabel,
  filterEnvironmentArtifacts,
} from "@t3tools/client-runtime/state/artifacts";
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

  const { environmentId } = params;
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

  const unhide = async (head: EnvironmentArtifactHead) => {
    if (!canUnhide || busy) return;
    setBusy(true);
    setError(null);
    const input = { threadId: head.threadId, artifactId: head.id, hidden: false };
    const result = await runAtomCommand(
      appAtomRegistry,
      artifactEnvironment.setVisibility,
      { environmentId, input },
      { reportFailure: false },
    );
    setBusy(false);
    if (result._tag !== "Success") setError(m(msg("Could not unhide the artifact.")));
  };

  if (all.length === 0 && AsyncResult.isSuccess(listResult)) {
    return (
      <View
        layout={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 8 }}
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
      <View layout={{ padding: 16, gap: 8 }}>
        {hasHidden && (
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingVertical: 4,
            }}
          >
            <Text color={colors.foreground} fontSize={14}>
              {m(msg("Show hidden"))}
            </Text>
            <Switch
              value={showHidden}
              accessibilityTitle={m(msg("Show hidden"))}
              onChange={setShowHidden}
            />
          </View>
        )}
        {error && (
          <Text color={colors.danger} fontSize={14}>
            {error}
          </Text>
        )}
        {artifacts.map((head) => (
          <View
            key={`${head.threadId}:${head.id}`}
            layout={{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              paddingHorizontal: 12,
              borderWidth: 1,
            }}
            style={{ background: colors.cardAlt, borderColor: colors.border, cornerRadius: 12 }}
          >
            <Pressable
              layout={{ flex: 1, paddingVertical: 12, gap: 4 }}
              onPress={() =>
                navigation.navigate("Artifact", {
                  environmentId,
                  threadId: head.threadId,
                  artifactId: head.id,
                  title: head.latest.title,
                })
              }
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
                  layout={{ flex: 1 }}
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
            </Pressable>
            {head.hiddenAt !== null &&
              (canUnhide ? (
                <Pressable
                  disabled={busy}
                  layout={{ paddingVertical: 12 }}
                  onPress={() => void unhide(head)}
                >
                  <Text color={colors.primaryText} fontSize={14}>
                    {m(msg("Unhide"))}
                  </Text>
                </Pressable>
              ) : (
                <Text color={colors.muted} fontSize={12}>
                  {m(msg("Hidden"))}
                </Text>
              ))}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}
