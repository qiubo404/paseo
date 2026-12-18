import { z } from "zod";
import type { AppUpdateCheckResult } from "./app-update-service.js";

const RELEASE_API_URL = "https://api.github.com/repos/getpaseo/paseo/releases/latest";
const RELEASE_PAGE_URL = "https://github.com/getpaseo/paseo/releases/latest";
const USER_AGENT = "Paseo-Review";
const REQUEST_TIMEOUT_MS = 10_000;

const releaseSchema = z.object({
  tag_name: z.string().regex(/^v?\d+\.\d+\.\d+$/),
  draft: z.literal(false),
  prerelease: z.literal(false),
  body: z.string().nullish(),
  published_at: z.string().nullish(),
});
const CHECK_INTERVAL_MS = 30 * 60 * 1000;

function isThrottled(response: Response): boolean {
  return (
    response.status === 429 ||
    (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0")
  );
}

// Read the latest release tag from the public redirect when the GitHub API is rate-limited.
async function readReleaseTagFromRedirect(): Promise<unknown> {
  const response = await fetch(RELEASE_PAGE_URL, {
    method: "HEAD",
    redirect: "manual",
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const location = response.headers.get("location");
  if (response.status !== 302 || !location) {
    throw new Error(`Release redirect check failed (HTTP ${response.status})`);
  }
  const target = new URL(location, RELEASE_PAGE_URL);
  const prefix = new URL("tag/", RELEASE_PAGE_URL);
  if (target.origin !== prefix.origin || !target.pathname.startsWith(prefix.pathname)) {
    throw new Error("Release redirect did not point to a valid release tag");
  }
  const tag = decodeURIComponent(target.pathname.slice(prefix.pathname.length));
  if (!tag || tag.includes("/")) {
    throw new Error("Release redirect returned an invalid release tag");
  }
  return {
    tag_name: tag,
    draft: false,
    prerelease: false,
    body: null,
    published_at: null,
  };
}

async function readOfficialRelease(): Promise<unknown> {
  const response = await fetch(RELEASE_API_URL, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (isThrottled(response)) {
    await response.body?.cancel();
    return readReleaseTagFromRedirect();
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Release check failed (HTTP ${response.status})`);
  }
  return response.json();
}

export function createReviewUpdateChecker(
  readRelease: () => Promise<unknown> = readOfficialRelease,
  now: () => number = () => Date.now(),
) {
  let cached: { expiresAt: number; release: Promise<z.infer<typeof releaseSchema>> } | null = null;
  return async (currentVersion: string): Promise<AppUpdateCheckResult> => {
    const result: AppUpdateCheckResult = {
      notificationOnly: true,
      downloading: false,
      hasUpdate: false,
      readyToInstall: false,
      currentVersion,
      latestVersion: currentVersion,
      body: null,
      date: null,
      errorMessage: null,
    };
    try {
      if (!cached || now() >= cached.expiresAt) {
        cached = {
          expiresAt: now() + CHECK_INTERVAL_MS,
          release: readRelease().then((value) => releaseSchema.parse(value)),
        };
      }
      const release = await cached.release;
      const latestVersion = release.tag_name.replace(/^v/, "");
      const baseVersion = currentVersion.replace(/^v/, "").split("-review.")[0];
      if (!/^\d+\.\d+\.\d+$/.test(baseVersion)) throw new Error("Invalid review base version");
      const latest = latestVersion.split(".").map(Number);
      const current = baseVersion.split(".").map(Number);
      const difference = latest.findIndex((value, index) => value !== current[index]);
      return {
        ...result,
        hasUpdate: difference >= 0 && latest[difference] > current[difference],
        latestVersion,
        body: release.body ?? null,
        date: release.published_at ?? null,
      };
    } catch (error) {
      cached = null;
      return { ...result, errorMessage: error instanceof Error ? error.message : String(error) };
    }
  };
}

export const checkReviewRelease = createReviewUpdateChecker();
