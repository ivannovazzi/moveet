/** What a removed secret is replaced with, in logs and in API responses. */
export const REDACTED_PLACEHOLDER = "••••••";

/** `scheme://user:password@`. Bounded, so long input stays linear to scan. */
const USERINFO = /([a-z][a-z0-9+.-]{0,30}:\/\/)[^\s"'<>\\/?#]*@/gi;

/** `?api_key=...`, `&access_token=...` and similar secret-looking query parameters. */
const SECRET_PARAM =
  /([?&][\w.-]{0,64}?(?:token|password|passwd|pwd|secret|key|auth|credential|signature)[\w.-]{0,64}=)[^&\s"'<>#\\]+/gi;

/**
 * Remove the credentials embedded in any URL inside `text`: userinfo and
 * secret-looking query parameters. Everything else, host included, is kept so
 * the text stays useful for diagnosis.
 */
export function redactUrlSecrets(text: string): string {
  let result = text;
  if (result.includes("://")) result = result.replace(USERINFO, `$1${REDACTED_PLACEHOLDER}@`);
  if (result.includes("=")) result = result.replace(SECRET_PARAM, `$1${REDACTED_PLACEHOLDER}`);
  return result;
}
