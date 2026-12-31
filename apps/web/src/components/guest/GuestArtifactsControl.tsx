import { artifactKindLabel } from "@t3tools/client-runtime/state/artifacts";
import { ArtifactHead } from "@t3tools/contracts/artifact";
import {
  GUEST_ARTIFACT_ROUTE,
  GUEST_ARTIFACTS_LIST_ROUTE,
  GUEST_SHARE_PARAM,
} from "@t3tools/contracts/guestShare";
import { htmlRenderThemeFragment, htmlRenderThemeMessage } from "@t3tools/shared/htmlRender";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { LayersIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useHtmlRenderTheme } from "~/hooks/useHtmlRenderTheme";
import { Button } from "../ui/button";

const GuestArtifactsListBody = Schema.Struct({
  artifacts: Schema.Array(ArtifactHead),
});
const decodeGuestArtifacts = Schema.decodeUnknownOption(GuestArtifactsListBody);

/**
 * Latest-only read-only artifact viewer for guest share viewers. Re-authorizes each artifact fetch
 * on the server with strict sandbox CSP and no-store headers.
 */
export function GuestArtifactsControl(props: {
  readonly shareId: string;
  readonly refreshKey: number;
}) {
  const gt = useGT();
  const theme = useHtmlRenderTheme();
  const [artifacts, setArtifacts] = useState<ReadonlyArray<ArtifactHead>>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the latest unhidden guest artifacts when the share timeline updates
  useEffect(() => {
    if (props.refreshKey < 0) return;
    let cancelled = false;
    void fetch(
      `${GUEST_ARTIFACTS_LIST_ROUTE}?${GUEST_SHARE_PARAM}=${encodeURIComponent(props.shareId)}`,
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (cancelled) return;
        const decoded = decodeGuestArtifacts(body);
        if (Option.isSome(decoded)) {
          setArtifacts(decoded.value.artifacts);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [props.shareId, props.refreshKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs host theme to the open guest artifact iframe
  useEffect(() => {
    frameRef.current?.contentWindow?.postMessage(htmlRenderThemeMessage(theme), "*");
  }, [theme]);

  if (artifacts.length === 0) return null;

  const selected =
    selectedId !== null ? (artifacts.find((entry) => entry.id === selectedId) ?? null) : null;
  const frameSrc = selected
    ? `${GUEST_ARTIFACT_ROUTE}?${GUEST_SHARE_PARAM}=${encodeURIComponent(props.shareId)}&id=${encodeURIComponent(selected.id)}&v=${selected.latest.version}${htmlRenderThemeFragment(theme)}`
    : null;

  return (
    <>
      <Button size="xs" variant="outline" onClick={() => setSelectedId(artifacts[0]?.id ?? null)}>
        <LayersIcon className="mr-1 size-3.5" />
        <span>{gt`Artifacts (${artifacts.length})`}</span>
      </Button>
      {selected && frameSrc ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={selected.latest.title}
          className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4 backdrop-blur-xs"
        >
          <div className="flex h-[min(85vh,52rem)] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-border bg-card shadow-lg">
            <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
              <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
                {artifacts.map((entry) => (
                  <Button
                    key={entry.id}
                    size="xs"
                    variant={entry.id === selected.id ? "secondary" : "ghost"}
                    onClick={() => setSelectedId(entry.id)}
                  >
                    <span className="max-w-44 truncate">{entry.latest.title}</span>
                    <span className="ml-1 text-2xs text-muted-foreground">
                      {artifactKindLabel(entry.latest.kind)}
                    </span>
                  </Button>
                ))}
              </div>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Close artifact`}
                onClick={() => setSelectedId(null)}
              >
                <XIcon className="size-4" />
              </Button>
            </div>
            <iframe
              ref={frameRef}
              key={frameSrc}
              src={frameSrc}
              title={selected.latest.title}
              sandbox="allow-scripts allow-downloads"
              className="block min-h-0 flex-1 border-0 bg-background"
            />
          </div>
        </div>
      ) : null}
    </>
  );
}
