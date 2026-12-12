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
