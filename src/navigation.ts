// Google moved Flow from labs.google/fx/tools/flow to flow.google.com
// (the old address now answers with a 308 redirect). Both are accepted.
const FLOW_HOSTS = new Set(["flow.google.com", "labs.google"]);

export const FLOW_PROJECT_LINK_SELECTOR = 'a[href*="/project/"]';

export function isFlowUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return url.protocol === "https:" && FLOW_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

// Project pages: https://flow.google.com/project/<id> (current) and
// https://labs.google/fx/<lang>/tools/flow/project/<id> (old).
export function isFlowProjectUrl(rawUrl: string): boolean {
  if (!isFlowUrl(rawUrl)) return false;
  const { pathname } = new URL(rawUrl);
  return /\/project\/[^/]+/i.test(pathname);
}

/** The project URL for a pasted project link or a bare project ID; undefined for a project name. */
export function flowProjectUrlFrom(reference: string): string | undefined {
  const value = reference.trim();
  const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
  const id = isFlowProjectUrl(value)
    ? new URL(value).pathname.match(new RegExp(`/project/(${uuid})(?:/|$)`, "i"))?.[1]
    : value.match(new RegExp(`^${uuid}$`, "i"))?.[0];
  return id ? `https://flow.google.com/project/${id.toLowerCase()}` : undefined;
}

export function canonicalFlowProjectUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    const match = url.pathname.match(/^(.*\/project\/[^/]+)\/edit\/[^/]+\/?$/i);
    if (!match) return rawUrl;
    url.pathname = match[1]!;
    url.search = "";
    url.hash = "";
    return url.href;
  } catch {
    return rawUrl;
  }
}
