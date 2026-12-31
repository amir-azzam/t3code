/** The page a guest link opens. It shows one shared thread to a browser with no T3 session. */
const GUEST_PAGE_PATH = "/guest";
/** The page a public artifact link opens, also without a T3 session. */
const SHARED_ARTIFACT_PAGE_PATH = "/shared-artifact";

/** True on a page anyone with a link can open, which must never connect to an environment. */
export function isGuestPage(): boolean {
  return isSessionlessPath(window.location.pathname);
}

/** Matches as the router does: any letter case, with or without a trailing slash. */
export function isSessionlessPath(pathname: string): boolean {
  const path = pathname.toLowerCase().replace(/\/+$/, "");
  return path === GUEST_PAGE_PATH || path === SHARED_ARTIFACT_PAGE_PATH;
}
