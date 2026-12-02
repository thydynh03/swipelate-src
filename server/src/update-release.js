import { json } from "./util.js";
import { validTag } from "./device-release.js";

const ROOT = "https://api.github.com/repos/thydynh03/swipelate/releases";
const error = (status, upstream) => {
  const response = json({ error: status === 404 ? "Release not found" : status === 400 ? "Invalid tag" : "GitHub unavailable", ...(upstream ? { upstream } : {}) }, status);
  response.headers.set("cache-control", "no-store");
  return response;
};

export async function release(request, env) {
  const url = new URL(request.url), tag = url.searchParams.get("tag");
  if (url.searchParams.getAll("tag").length !== 1 || (tag !== "latest" && !validTag(tag))) return error(400);

  // Canonical, anonymous cache key: extra queries/headers cannot fragment the cache.
  const key = new Request(`${url.origin}/update/release?tag=${encodeURIComponent(tag)}`);
  const cache = globalThis.caches?.default;
  try {
    const cached = await cache?.match(key);
    if (cached) return cached;
  } catch { /* Cache outages must not block updates. */ }

  const remember = async (response) => {
    response.headers.set("cache-control", "public, max-age=300");
    try { await cache?.put(key, response.clone()); } catch { /* Best-effort cache. */ }
    return response;
  };

  let response;
  try {
    const token = env.GITHUB_RELEASE_TOKEN?.trim();
    const upstream = await fetch(ROOT + (tag === "latest" ? "/latest" : "/tags/" + encodeURIComponent(tag)), {
      method: "GET", redirect: "manual", signal: AbortSignal.timeout(15000),
      headers: {
        "User-Agent": "Swipelate-updater", Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    if (!upstream.ok) {
      // Status only: never log the token, upstream body or request headers.
      console.log("GitHub release HTTP error:", upstream.status);
      if (upstream.status === 404) return remember(error(404));
      return error(502, upstream.status);
    }
    const data = await upstream.json();
    // A token may see drafts; they must never be exposed by this public endpoint.
    if (data?.draft === true) return remember(error(404));
    if (!validTag(data?.tag_name) || !Array.isArray(data.assets) ||
        (tag !== "latest" && data.tag_name !== tag) || (tag === "latest" && data.prerelease)) return error(502);
    response = json({
      tag_name: data.tag_name, name: data.name ?? "", body: data.body ?? "",
      prerelease: !!data.prerelease, html_url: data.html_url ?? "", published_at: data.published_at ?? "",
      assets: data.assets.map(({ name, browser_download_url, size }) => ({ name, browser_download_url, size })),
    });
  } catch {
    console.log("GitHub release request or JSON failed");
    return error(502);
  }
  return remember(response);
}
