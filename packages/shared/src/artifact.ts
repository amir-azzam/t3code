import { ARTIFACT_SHARE_PAGE_ROUTE } from "@t3tools/contracts/artifactShare";
import {
  ARTIFACT_SLUG_PATTERN,
  type ArtifactKind,
  type ArtifactVendorLib,
} from "@t3tools/contracts/artifact";

/**
 * Strict response-header CSP for artifacts: opaque origin with scripts and downloads only.
 * Drops `allow-forms` and `allow-popups` because `<meta>` CSP ignores `sandbox` and `form-action`.
 */
export const ARTIFACT_RESPONSE_CSP = [
  "sandbox allow-scripts allow-downloads",
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data: blob:",
  "media-src data: blob:",
  "connect-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

/** Document-level CSP embedded inside host-assembled `srcdoc` / WebView HTML. */
const ARTIFACT_DOCUMENT_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data: blob:",
  "media-src data: blob:",
  "connect-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
].join("; ");

export const ARTIFACT_IFRAME_SANDBOX = "allow-scripts allow-downloads";

const ARTIFACT_VENDOR_SLOT_PREFIX = "<!--T3_ARTIFACT_VENDOR:";
const ARTIFACT_VENDOR_SLOT_SUFFIX = "-->";

export function artifactVendorSlot(lib: ArtifactVendorLib): string {
  return `${ARTIFACT_VENDOR_SLOT_PREFIX}${lib}${ARTIFACT_VENDOR_SLOT_SUFFIX}`;
}

export function escapeInlineScript(code: string): string {
  return code.replace(/<\/script/gi, "<\\/script");
}

/** Replaces vendor placeholder comments inside a compiled shell with cached vendor scripts. */
export function assembleArtifactHtml(
  shellHtml: string,
  vendorCodeByLib: Readonly<Partial<Record<ArtifactVendorLib, string>>>,
): string {
  return shellHtml.replace(/<!--T3_ARTIFACT_VENDOR:([a-z0-9-]+)-->/g, (match, lib: string) => {
    const code = vendorCodeByLib[lib as ArtifactVendorLib];
    if (code === undefined) return match;
    return `<script>${escapeInlineScript(code)}</script>`;
  });
}

const escapeAttribute = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

export function injectArtifactDocumentCsp(html: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(ARTIFACT_DOCUMENT_CSP)}">`;
  const doctype = /^\uFEFF?\s*<!doctype[^>]*>/i.exec(html);
  return doctype
    ? `${doctype[0]}${meta}${html.slice(doctype[0].length)}`
    : `<!doctype html>${meta}${html}`;
}

/** Rejects `<meta http-equiv="refresh">` which can navigate an opaque sandboxed frame. */
export function hasMetaRefreshTag(html: string): boolean {
  return /<meta(?=[\s/])[^>]*\bhttp-equiv\s*=\s*(?:"refresh"|'refresh'|refresh\b)/i.test(html);
}

export function normalizeArtifactSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[^a-z0-9]+|[-_]+$/g, "")
    .slice(0, 64);
  if (cleaned.length > 0 && ARTIFACT_SLUG_PATTERN.test(cleaned)) {
    return cleaned;
  }
  return "artifact";
}

export function isValidArtifactId(value: string): boolean {
  return ARTIFACT_SLUG_PATTERN.test(value);
}

export function artifactHasCompiledDocument(kind: ArtifactKind): boolean {
  return kind === "react" || kind === "html" || kind === "svg" || kind === "mermaid";
}

export function artifactSourceFileExtension(kind: ArtifactKind, language?: string): string {
  switch (kind) {
    case "react":
      return ".tsx";
    case "html":
      return ".html";
    case "svg":
      return ".svg";
    case "mermaid":
      return ".mmd";
    case "markdown":
      return ".md";
    case "code": {
      const normalized = language?.trim().toLowerCase();
      switch (normalized) {
        case "ts":
        case "typescript":
          return ".ts";
        case "tsx":
          return ".tsx";
        case "js":
        case "javascript":
          return ".js";
        case "jsx":
          return ".jsx";
        case "py":
        case "python":
          return ".py";
        case "rs":
        case "rust":
          return ".rs";
        case "go":
          return ".go";
        case "json":
          return ".json";
        case "yaml":
        case "yml":
          return ".yaml";
        case "sql":
          return ".sql";
        case "sh":
        case "bash":
        case "shell":
          return ".sh";
        case "css":
          return ".css";
        default:
          return ".txt";
      }
    }
  }
}

export function artifactDownloadFileName(
  title: string,
  kind: ArtifactKind,
  mode: "document" | "source",
  language?: string,
): string {
  const base =
    title
      .replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120) || "Artifact";
  if (mode === "document" && artifactHasCompiledDocument(kind)) {
    return `${base}.html`;
  }
  return `${base}${artifactSourceFileExtension(kind, language)}`;
}

export interface ArtifactShareLink {
  readonly origin: string;
  readonly token: string;
}

const parseUrl = (value: string): URL | null => {
  try {
    return new URL(value.trim());
  } catch {
    return null;
  }
};

/** Reads a pasted `<origin>/shared-artifact#<token>` link. */
export function parseArtifactShareUrl(rawUrl: string): ArtifactShareLink | null {
  const url = parseUrl(rawUrl);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return null;
  if (url.pathname.replace(/\/$/, "") !== ARTIFACT_SHARE_PAGE_ROUTE) return null;
  const token = url.hash.slice(1);
  return token.length > 0 ? { origin: url.origin, token } : null;
}

export const buildArtifactImportAppLink = (shareUrl: string): string =>
  `t3code://artifact-import?${new URLSearchParams({ url: shareUrl })}`;

/** Reads the share link from a `t3code://artifact-import` link on any app channel scheme. */
export function readArtifactImportAppLink(value: string): string | null {
  const url = parseUrl(value);
  if (!url || !/^t3code(-[a-z]+)?:$/.test(url.protocol) || url.host !== "artifact-import") {
    return null;
  }
  const shareUrl = url.searchParams.get("url");
  return shareUrl !== null && parseArtifactShareUrl(shareUrl) !== null ? shareUrl : null;
}
