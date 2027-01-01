import type { ArtifactKind } from "@t3tools/contracts/artifact";
import {
  CodeIcon,
  ComponentIcon,
  FileTextIcon,
  GitBranchIcon,
  GlobeIcon,
  ImageIcon,
} from "lucide-react";
import { cn } from "~/lib/utils";

const icons = {
  react: ComponentIcon,
  html: GlobeIcon,
  markdown: FileTextIcon,
  mermaid: GitBranchIcon,
  svg: ImageIcon,
  code: CodeIcon,
} satisfies Record<ArtifactKind, typeof CodeIcon>;

export function ArtifactKindIcon({ kind, className }: { kind: ArtifactKind; className?: string }) {
  const Icon = icons[kind];
  return <Icon aria-hidden className={cn("size-4 shrink-0 text-muted-foreground", className)} />;
}
