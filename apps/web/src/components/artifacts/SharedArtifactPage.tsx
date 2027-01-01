import {
  artifactExportFileName,
  fetchSharedArtifactPayload,
  toPublicArtifactSource,
} from "@t3tools/client-runtime/state/artifacts";
import {
  ARTIFACT_SHARE_PAGE_ROUTE,
  type PublicArtifactReadResult,
} from "@t3tools/contracts/artifactShare";
import {
  type ArtifactViewport,
  artifactDownloadFileName,
  artifactHasCompiledDocument,
  buildArtifactImportAppLink,
} from "@t3tools/shared/artifact";
import { T, useGT } from "gt-react";
import { CheckIcon, FileJsonIcon, LinkIcon, MoonIcon, SunIcon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import ChatMarkdown from "~/components/ChatMarkdown";
import type { MarkdownExtensions } from "~/markdown/wordsHast";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { ArtifactActions } from "./ArtifactActions";
import { ArtifactKindIcon } from "./ArtifactKindIcon";
import {
  ArtifactViewToggle,
  ArtifactViewportMenu,
  ArtifactResponsiveFrame,
  useArtifactDocument,
} from "./ArtifactResponsiveFrame";
import { T3Wordmark } from "../T3Wordmark";
import { MenuItem, MenuSeparator } from "../ui/menu";
import { useTheme } from "~/hooks/useTheme";
import { ReadOnlySourcePreview } from "../files/AttachmentFilePreview";
import { Button } from "../ui/button";
import { downloadTextFile } from "./downloadTextFile";

// Anyone can write a shared artifact, so its Markdown loads no URL and its links are text.
const SHARED_MARKDOWN: MarkdownExtensions = { inert: true };

/**
 * The token stays in the URL hash, which never reaches a server log, so a reload still works.
 * Pasting another share link into the tab changes only the hash.
 */
const readShareToken = () => window.location.hash.slice(1);

function subscribeShareToken(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

type Loaded =
  | { readonly status: "loading" }
  | { readonly status: "unavailable" }
  | {
      readonly status: "ready";
      readonly artifact: PublicArtifactReadResult;
      readonly document: {
        shellHtml: string;
        vendorAssets: PublicArtifactReadResult["vendorAssets"];
      } | null;
    };

export function SharedArtifactPage() {
  const token = useSyncExternalStore(subscribeShareToken, readShareToken);
  return <SharedArtifactView key={token} token={token} />;
}

function SharedArtifactView({ token }: { readonly token: string }) {
  const gt = useGT();
  const shareUrl = `${window.location.origin}${ARTIFACT_SHARE_PAGE_ROUTE}#${token}`;
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  const [showSource, setShowSource] = useState(false);
  const { resolvedTheme, setTheme } = useTheme();
  const [viewport, setViewport] = useState<ArtifactViewport>("full");
  const source = useCopyToClipboard();
  const link = useCopyToClipboard();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the shared artifact from the server that served this page
  useEffect(() => {
    const controller = new AbortController();
    void fetchSharedArtifactPayload(shareUrl, controller.signal).then(
      (artifact) => {
        if (controller.signal.aborted) return;
        const { shellHtml, vendorAssets, kind } = artifact;
        const document =
          shellHtml && artifactHasCompiledDocument(kind) ? { shellHtml, vendorAssets } : null;
        setLoaded({ status: "ready", artifact, document });
      },
      () => {
        if (!controller.signal.aborted) setLoaded({ status: "unavailable" });
      },
    );
    return () => controller.abort();
  }, [shareUrl]);
  const documentData = loaded.status === "ready" ? loaded.document : null;
  const { state, retry } = useArtifactDocument(documentData);
  const title = loaded.status === "ready" ? loaded.artifact.title : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- names the browser tab after the shared artifact
  useEffect(() => {
    if (title !== null) document.title = title;
  }, [title]);

  if (loaded.status !== "ready") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-background p-6 text-sm text-muted-foreground">
        {loaded.status === "loading" ? (
          gt`Loading artifact...`
        ) : (
          <>
            <h1 className="font-medium text-foreground">{gt`This link is unavailable`}</h1>
            <span>{gt`Check the link or ask for a new one.`}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => window.location.reload()}
            >{gt`Retry`}</Button>
          </>
        )}
      </div>
    );
  }
  const { artifact } = loaded;
  const { kind, version, content, language } = artifact;
  const code = showSource || (!documentData && kind !== "markdown");
  const filename = artifactDownloadFileName(artifact.title, kind, "source", language);
  return (
    <div className="@container flex h-full min-h-0 flex-col bg-background text-foreground">
      <header className="flex h-11 shrink-0 items-center gap-2 overflow-x-auto border-b px-3">
        <T3Wordmark
          className="hidden h-4 shrink-0 text-muted-foreground @[38rem]:block"
          aria-label="T3"
        />
        <ArtifactKindIcon kind={kind} />
        <h1 className="min-w-12 flex-1 truncate text-sm font-medium">{artifact.title}</h1>
        <span className="text-xs text-muted-foreground tabular-nums">{`v${version}`}</span>
        {(documentData || kind === "markdown") && (
          <ArtifactViewToggle
            preview
            value={code ? "code" : "preview"}
            onChange={(next) => setShowSource(next === "code")}
          />
        )}
        {!code && (kind === "react" || kind === "html") && (
          <ArtifactViewportMenu value={viewport} onChange={setViewport} />
        )}
        <Button
          size="xs"
          variant="ghost"
          aria-label={gt`Copy link`}
          onClick={() => link.copyToClipboard(shareUrl)}
        >
          {link.isCopied ? <CheckIcon /> : <LinkIcon />}
          <span className="hidden @[40rem]:inline">
            <T>Copy link</T>
          </span>
        </Button>
        <Button
          size="xs"
          render={<a href={buildArtifactImportAppLink(shareUrl)} />}
          aria-label={gt`Open in T3 Code`}
        >
          <span className="hidden @[32rem]:inline">
            <T>Open in T3 Code</T>
          </span>
          <T3Wordmark className="h-3 @[32rem]:hidden" />
        </Button>
        <ArtifactActions
          copy={() => source.copyToClipboard(content)}
          downloadSource={() => downloadTextFile(filename, content, "text/plain")}
          downloadHtml={
            state.status === "ready"
              ? () =>
                  downloadTextFile(
                    artifactDownloadFileName(artifact.title, kind, "document", language),
                    state.html,
                    "text/html",
                  )
              : null
          }
        >
          <MenuItem
            onClick={() =>
              downloadTextFile(
                artifactExportFileName(artifact.title),
                JSON.stringify(toPublicArtifactSource(artifact)),
                "application/json",
              )
            }
          >
            <FileJsonIcon />
            {gt`Export file`}
          </MenuItem>
          <MenuSeparator />
          <MenuItem onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}>
            {resolvedTheme === "dark" ? (
              <>
                <SunIcon />
                {gt`Use light theme`}
              </>
            ) : (
              <>
                <MoonIcon />
                {gt`Use dark theme`}
              </>
            )}
          </MenuItem>
        </ArtifactActions>
      </header>
      <main className="min-h-0 flex-1 overflow-hidden">
        {code ? (
          <ReadOnlySourcePreview name={filename} text={content} />
        ) : kind === "markdown" ? (
          <div className="h-full overflow-auto p-5">
            <ChatMarkdown
              cwd={undefined}
              text={content}
              parseRawHtml={false}
              extensions={SHARED_MARKDOWN}
            />
          </div>
        ) : state.status === "ready" ? (
          <ArtifactResponsiveFrame title={artifact.title} html={state.html} viewport={viewport} />
        ) : state.status === "error" ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
            {gt`Could not load preview.`}
            <div className="flex gap-2">
              <Button
                size="xs"
                variant="outline"
                onClick={() => setShowSource(true)}
              >{gt`View code`}</Button>
              <Button size="xs" onClick={retry}>{gt`Retry`}</Button>
            </div>
          </div>
        ) : (
          <p className="p-4 text-sm text-muted-foreground">{gt`Preparing artifact...`}</p>
        )}
      </main>
    </div>
  );
}
