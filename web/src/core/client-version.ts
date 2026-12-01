/**
 * The build number of this app, sent on every API request as `X-Client-Version`.
 *
 * `vite.config.ts` writes it at build time: `CLIENT_VERSION` from the environment when the
 * deploy names one, otherwise the minutes since 1970 at the moment of the build, so a later
 * build always carries a larger number. The same number is left in `dist/version.json`.
 * The API answers `426 client_outdated` to a build below its `MIN_CLIENT_VERSION`, and
 * `GET /api/v1/config` says the minimum so the app can find out before it calls anything else.
 *
 * Under Vitest the constant does not exist and the version is 0.
 */
export const CLIENT_VERSION: number =
  typeof __CLIENT_VERSION__ === "number" && Number.isInteger(__CLIENT_VERSION__) && __CLIENT_VERSION__ >= 0
    ? __CLIENT_VERSION__
    : 0;

/**
 * Whether a build is older than the server accepts.
 * A build numbered 0 has no number (development, tests) and is never told it is old.
 */
export function isOutdated(clientVersion: number, minClientVersion: number): boolean {
  if (!Number.isInteger(clientVersion) || clientVersion <= 0) return false;
  if (!Number.isFinite(minClientVersion)) return false;
  return clientVersion < minClientVersion;
}
