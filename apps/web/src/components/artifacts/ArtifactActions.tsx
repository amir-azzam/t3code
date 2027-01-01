import { useGT } from "gt-react";
import { CopyIcon, DownloadIcon, EllipsisIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";

export function ArtifactActions(props: {
  copy: () => void;
  downloadSource: () => void;
  downloadHtml: (() => void) | null;
  children: ReactNode;
}) {
  const gt = useGT();
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button size="icon-xs" variant="ghost" aria-label={gt`More actions`}>
            <EllipsisIcon />
          </Button>
        }
      />
      <MenuPopup align="end">
        <MenuItem onClick={props.copy}>
          <CopyIcon />
          {gt`Copy source`}
        </MenuItem>
        {props.downloadHtml && (
          <MenuItem onClick={props.downloadHtml}>
            <DownloadIcon />
            {gt`Download HTML`}
          </MenuItem>
        )}
        <MenuItem onClick={props.downloadSource}>
          <DownloadIcon />
          {gt`Download source`}
        </MenuItem>
        {props.children}
      </MenuPopup>
    </Menu>
  );
}
