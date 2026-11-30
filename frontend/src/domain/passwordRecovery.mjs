const RECOVERY_QUERY_KEYS = [
  "access_token", "refresh_token", "token", "token_hash", "type", "code",
  "error", "error_code", "error_description", "recovery",
];

export function parsePasswordRecoveryUrl(href) {
  const url = new URL(href);
  const fragment = new URLSearchParams(url.hash.slice(1));
  const value = (key) => fragment.get(key) ?? url.searchParams.get(key) ?? "";
  const accessToken = value("access_token");
  const tokenHash = value("token_hash");
  const token = value("token");
  const type = value("type");
  const recoveryMarker = value("recovery") === "1";
  const error = value("error");
  const errorCode = value("error_code");
  const errorDescription = value("error_description").replaceAll("+", " ");

  const cleanUrl = new URL(url);
  cleanUrl.hash = "";
  for (const key of RECOVERY_QUERY_KEYS) cleanUrl.searchParams.delete(key);

  return {
    isRecovery: type === "recovery" || recoveryMarker || Boolean(accessToken || tokenHash || token),
    expired: Boolean(error || errorCode),
    errorDescription,
    accessToken,
    tokenHash,
    token,
    cleanUrl,
  };
}
