import {
  artifactExportFileName,
  artifactKindLabel,
  assembleArtifactDocument,
  fetchSharedArtifactPayload,
  toPublicArtifactSource,
} from "@t3tools/client-runtime/state/artifacts";
import {
  ARTIFACT_SHARE_PAGE_ROUTE,
  type PublicArtifactReadResult,
} from "@t3tools/contracts/artifactShare";
import {
  ARTIFACT_IFRAME_SANDBOX,
  artifactDownloadFileName,
  artifactHasCompiledDocument,
  buildArtifactImportAppLink,
} from "@t3tools/shared/artifact";
import { htmlRenderThemeMessage } from "@t3tools/shared/htmlRender";
import { T, useGT } from "gt-react";
import {
  CheckIcon,
  Code2Icon,
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  FileJsonIcon,
  LinkIcon,
  MoonIcon,
  SunIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useHtmlRenderTheme } from "~/hooks/useHtmlRenderTheme";
import { useTheme } from "~/hooks/useTheme";
import { Button } from "../ui/button";
import { downloadTextFile } from "./downloadTextFile";

let capturedToken: string | null = null;

/** The token travels in the URL hash, so it never reaches a server log. Read it once. */
function takeShareToken(): string {
  if (capturedToken === null) {
    capturedToken = window.location.hash.slice(1);
    window.history.replaceState(window.history.state, "", window.location.pathname);
  }
  return capturedToken;
}

type Loaded =
  | { readonly status: "loading" }
  | { readonly status: "unavailable" }
  | {
      readonly status: "ready";
      readonly artifact: PublicArtifactReadResult;
      /** The runnable document of a compiled kind, else null. */
      readonly html: string | null;
    };

async function loadSharedArtifact(shareUrl: string, signal: AbortSignal): Promise<Loaded> {
  const artifact = await fetchSharedArtifactPayload(shareUrl, signal);
  const html =
    artifact.shellHtml === undefined || !artifactHasCompiledDocument(artifact.kind)
      ? null
      : await assembleArtifactDocument({
          document: { shellHtml: artifact.shellHtml, vendorAssets: artifact.vendorAssets },
          resolveUrl: (relativeUrl) => relativeUrl,
          fetcher: {
            fetchText: async (url) => {
              const response = await fetch(url);
              if (!response.ok) throw new Error(`${response.status}`);
              return response.text();
            },
          },
        });
  return { status: "ready", artifact, html };
}

export function SharedArtifactPage() {
  const gt = useGT();
  const [token] = useState(takeShareToken);
  const shareUrl = `${window.location.origin}${ARTIFACT_SHARE_PAGE_ROUTE}#${token}`;
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  const [showSource, setShowSource] = useState(false);
  const { resolvedTheme, setTheme } = useTheme();
  const theme = useHtmlRenderTheme();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const source = useCopyToClipboard();
  const link = useCopyToClipboard();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the shared artifact from the server that served this page
  useEffect(() => {
    const controller = new AbortController();
    void loadSharedArtifact(shareUrl, controller.signal).then(
      (next) => setLoaded(next),
      () => {
        if (!controller.signal.aborted) setLoaded({ status: "unavailable" });
      },
    );
    return () => controller.abort();
  }, [shareUrl]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes theme changes into the sandboxed artifact iframe
  useEffect(() => {
    frameRef.current?.contentWindow?.postMessage(htmlRenderThemeMessage(theme), "*");
  }, [theme]);

  const title = loaded.status === "ready" ? loaded.artifact.title : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- names the browser tab after the shared artifact
  useEffect(() => {
    if (title !== null) document.title = title;
  }, [title]);

  if (loaded.status !== "ready") {
    return (
      <div className="flex h-full items-center justify-center bg-background p-6 text-sm text-muted-foreground">
        {loaded.status === "loading"
          ? gt`Loading artifact...`
          : gt`This shared artifact is not available.`}
      </div>
    );
  }

  const { artifact, html } = loaded;
  const sourceOnly = html === null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="rounded bg-muted px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
            {artifactKindLabel(artifact.kind)}
          </span>
          <h1 className="truncate text-sm font-medium">{artifact.title}</h1>
          <span className="text-xs text-muted-foreground">{`v${artifact.version}`}</span>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {sourceOnly ? null : (
            <>
              <Button
                size="xs"
                variant={showSource ? "ghost" : "secondary"}
                onClick={() => setShowSource(false)}
              >
                <EyeIcon className="mr-1 size-3.5" />
                {gt`Preview`}
              </Button>
              <Button
                size="xs"
                variant={showSource ? "secondary" : "ghost"}
                onClick={() => setShowSource(true)}
              >
                <Code2Icon className="mr-1 size-3.5" />
                {gt`Source`}
              </Button>
            </>
          )}
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Copy source`}
            title={gt`Copy source`}
            onClick={() => source.copyToClipboard(artifact.content)}
          >
            {source.isCopied ? (
              <CheckIcon className="size-3.5" />
            ) : (
              <CopyIcon className="size-3.5" />
            )}
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Download`}
            title={gt`Download`}
            onClick={() =>
              downloadTextFile(
                artifactDownloadFileName(
                  artifact.title,
                  artifact.kind,
                  html === null ? "source" : "document",
                  artifact.language,
                ),
                html ?? artifact.content,
                html === null ? "text/plain" : "text/html",
              )
            }
          >
            <DownloadIcon className="size-3.5" />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Export artifact file`}
            title={gt`Export artifact file`}
            onClick={() =>
              downloadTextFile(
                artifactExportFileName(artifact.title),
                JSON.stringify(toPublicArtifactSource(artifact)),
                "application/json",
              )
            }
          >
            <FileJsonIcon className="size-3.5" />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={resolvedTheme === "dark" ? gt`Use light theme` : gt`Use dark theme`}
            title={resolvedTheme === "dark" ? gt`Use light theme` : gt`Use dark theme`}
            onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
          >
            {resolvedTheme === "dark" ? (
              <SunIcon className="size-3.5" />
            ) : (
              <MoonIcon className="size-3.5" />
            )}
          </Button>
          <Button size="xs" variant="outline" onClick={() => link.copyToClipboard(shareUrl)}>
            {link.isCopied ? (
              <CheckIcon className="mr-1 size-3.5" />
            ) : (
              <LinkIcon className="mr-1 size-3.5" />
            )}
            <T>Copy link</T>
          </Button>
          <Button size="xs" render={<a href={buildArtifactImportAppLink(shareUrl)} />}>
            <T>Open in T3 Code</T>
          </Button>
        </div>
      </header>
      <main className="min-h-0 flex-1 overflow-hidden">
        {html !== null && !showSource ? (
          <iframe
            ref={frameRef}
            title={artifact.title}
            sandbox={ARTIFACT_IFRAME_SANDBOX}
            srcDoc={html}
            onLoad={() =>
              frameRef.current?.contentWindow?.postMessage(htmlRenderThemeMessage(theme), "*")
            }
            className="block h-full w-full border-0 bg-background"
          />
        ) : (
          <pre
            className={
              artifact.kind === "markdown"
                ? "h-full overflow-auto p-5 font-sans text-sm leading-6 whitespace-pre-wrap"
                : "h-full overflow-auto p-4 font-mono text-xs leading-5"
            }
          >
            {artifact.content}
          </pre>
        )}
      </main>
    </div>
  );
}
