import {
  loadAssembledArtifactDocument,
  type ArtifactDocumentState,
  type ArtifactPanelTab,
} from "@t3tools/client-runtime/state/artifacts";
import type { ThreadArtifactDocumentResult } from "@t3tools/contracts/artifact";
import {
  ARTIFACT_IFRAME_SANDBOX,
  ARTIFACT_VIEWPORT_PRESETS,
  computeArtifactViewportFrame,
  parseArtifactRuntimeErrorMessage,
  type ArtifactRuntimeError,
  type ArtifactViewport,
} from "@t3tools/shared/artifact";
import { htmlRenderThemeMessage } from "@t3tools/shared/htmlRender";
import { useGT } from "gt-react";
import {
  CodeIcon,
  EyeIcon,
  GitCompareIcon,
  MonitorIcon,
  SmartphoneIcon,
  TabletIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useHtmlRenderTheme } from "~/hooks/useHtmlRenderTheme";
import { observeResize } from "~/lib/observeResize";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../ui/select";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

type ArtifactDocument = Pick<ThreadArtifactDocumentResult, "vendorAssets" | "shellHtml">;

export function useArtifactDocument(document: ArtifactDocument | null, baseUrl?: string | null) {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{
    document: ArtifactDocument;
    state: ArtifactDocumentState;
    attempt: number;
    baseUrl: string | null | undefined;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load runtime chunks from the environment that owns this document
  useEffect(() => {
    if (!document) return;
    let cancelled = false;
    void loadAssembledArtifactDocument(document, baseUrl).then((state) => {
      if (!cancelled) setLoaded({ document, state, attempt, baseUrl });
    });
    return () => {
      cancelled = true;
    };
  }, [document, baseUrl, attempt]);
  const state: ArtifactDocumentState =
    loaded &&
    loaded.document === document &&
    loaded.attempt === attempt &&
    loaded.baseUrl === baseUrl
      ? loaded.state
      : { status: "loading" };
  return { state, retry: () => setAttempt((value) => value + 1) };
}

export function ArtifactViewToggle(props: {
  value: ArtifactPanelTab;
  onChange: (value: ArtifactPanelTab) => void;
  preview: boolean;
  changes?: boolean;
}) {
  const gt = useGT();
  return (
    <ToggleGroup
      value={[props.value]}
      onValueChange={([next]) => {
        if (next === "preview" || next === "code" || next === "changes") props.onChange(next);
      }}
    >
      {props.preview && (
        <Toggle value="preview" aria-label={gt`Preview`} title={gt`Preview`}>
          <EyeIcon className="size-3.5 @[32rem]:hidden" />
          <span className="hidden @[32rem]:inline">{gt`Preview`}</span>
        </Toggle>
      )}
      <Toggle value="code" aria-label={gt`Code`} title={gt`Code`}>
        <CodeIcon className="size-3.5 @[32rem]:hidden" />
        <span className="hidden @[32rem]:inline">{gt`Code`}</span>
      </Toggle>
      {props.changes !== undefined && (
        <Toggle
          value="changes"
          disabled={!props.changes}
          aria-label={gt`Changes`}
          title={gt`Changes`}
        >
          <GitCompareIcon className="size-3.5 @[32rem]:hidden" />
          <span className="hidden @[32rem]:inline">{gt`Changes`}</span>
        </Toggle>
      )}
    </ToggleGroup>
  );
}

export function ArtifactViewportMenu(props: {
  value: ArtifactViewport;
  onChange: (value: ArtifactViewport) => void;
}) {
  const gt = useGT();
  const labels = { full: gt`Full`, tablet: gt`Tablet 768px`, mobile: gt`Mobile 390px` };
  const Icon = { full: MonitorIcon, tablet: TabletIcon, mobile: SmartphoneIcon }[props.value];
  return (
    <Select<ArtifactViewport>
      value={props.value}
      onValueChange={(value) => {
        if (value) props.onChange(value);
      }}
    >
      <SelectTrigger
        size="compact"
        variant="ghost"
        aria-label={gt`Viewport`}
        title={labels[props.value]}
      >
        <Icon className="size-3.5" />
      </SelectTrigger>
      <SelectPopup matchTriggerWidth={false} alignItemWithTrigger={false} align="end">
        {(Object.keys(ARTIFACT_VIEWPORT_PRESETS) as ArtifactViewport[]).map((value) => (
          <SelectItem key={value} value={value}>
            {labels[value]}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

export function ArtifactResponsiveFrame(props: {
  html: string;
  title: string;
  viewport: ArtifactViewport;
  onFix?: (error: ArtifactRuntimeError) => void;
}) {
  const gt = useGT();
  const view = useOwnerWindow();
  const theme = useHtmlRenderTheme();
  const frame = useRef<HTMLIFrameElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<ArtifactRuntimeError | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const full = props.viewport === "full";
  const report = !!props.onFix;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listen before an inline script can report an initialization failure
  useLayoutEffect(() => {
    if (!report) return;
    const receive = (event: MessageEvent) => {
      if (!event.source || event.source !== frame.current?.contentWindow) return;
      const diagnostic = parseArtifactRuntimeErrorMessage(event.data);
      if (diagnostic) setError((current) => current ?? diagnostic);
    };
    view.addEventListener("message", receive);
    return () => view.removeEventListener("message", receive);
  }, [view, report]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- size the CSS viewport from the available panel area
  useLayoutEffect(() => {
    if (!host.current || full) return;
    return observeResize(host.current, ([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
  }, [full]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize theme changes without reloading the iframe
  useEffect(() => {
    frame.current?.contentWindow?.postMessage(htmlRenderThemeMessage(theme), "*");
  }, [theme]);
  const { width, height, scale } = computeArtifactViewportFrame(
    props.viewport,
    size.width,
    size.height,
  );
  return (
    <div className="flex h-full min-h-0 flex-col">
      {error && props.onFix && (
        <div
          role="alert"
          className="flex h-10 shrink-0 items-center gap-2 border-b border-destructive/20 bg-destructive/10 px-3 py-1.5"
        >
          <span className="min-w-0 flex-1 truncate text-xs">{error.message}</span>
          <Button
            size="xs"
            variant="outline"
            onClick={() => props.onFix?.(error)}
          >{gt`Fix with Agent`}</Button>
        </div>
      )}
      <div
        ref={host}
        className={
          full
            ? "min-h-0 flex-1"
            : "flex min-h-0 flex-1 justify-center overflow-hidden bg-muted/50 p-3"
        }
      >
        <div
          className={
            full ? "h-full w-full" : "shrink-0 overflow-hidden rounded-lg ring-1 ring-border"
          }
          style={full ? undefined : { width: width * scale }}
        >
          <iframe
            ref={frame}
            sandbox={ARTIFACT_IFRAME_SANDBOX}
            srcDoc={props.html}
            title={props.title}
            className="block size-full origin-top-left border-0 bg-background"
            style={full ? undefined : { width, height, transform: `scale(${scale})` }}
            onLoad={() =>
              frame.current?.contentWindow?.postMessage(htmlRenderThemeMessage(theme), "*")
            }
          />
        </div>
      </div>
    </div>
  );
}
