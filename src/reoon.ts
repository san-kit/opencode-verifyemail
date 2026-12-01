/**
 * The one HTTP path to Reoon, shared by every tool in this plugin.
 *
 * Reoon accepts the API key only as a URL query parameter, so every request
 * URL is secret-bearing. This module is the only place that sends one, and it
 * guarantees that:
 * - the URL and `error.message` (which can embed the URL) are never returned;
 * - redirects are refused, so the key is never forwarded to another host;
 * - the reply body is capped while streaming;
 * - error text from Reoon is redacted and reduced to one short ASCII line
 *   before anything is shown to the model.
 */

export const REOON_API_BASE = "https://emailverifier.reoon.com/api/v1";
export const MAX_BODY_BYTES = 64 * 1024;

export type Failure = { ok: false; message: string; httpStatus?: number };

/** Wording that differs between calls (a verification may be billed; a balance check is free). */
export type CallMessages = {
  /** Shown when the request ran past its timeout. */
  timeout: string;
  /** Shown when the user stopped the session mid-request. */
  cancelled: string;
  /** Shown for a reply that is neither a result nor a recognisable error. */
  unexpected: string;
  /** Appended to generic HTTP errors, e.g. whether retrying may cost a credit. */
  retryHint: string;
};

export const KEY_REJECTED =
  'Reoon rejected the API key. Run /connect and choose "Reoon Email Verifier", or fix REOON_API_KEY. Do not retry until fixed.';
export const RATE_LIMITED =
  "Reoon rate-limited this request. Wait before trying again; do not retry immediately.";
export const NO_CREDITS =
  "Reoon reports no credits left. Tell the user to top up their Reoon account. Do not retry.";
const NETWORK_ERROR =
  "Could not reach Reoon (network error). No result. Check the connection before retrying.";

/** Shorter values are not secrets worth matching, and would mangle ordinary words. */
const MIN_REDACTABLE_KEY = 8;

/** The key as it may appear in text: raw, percent-encoded, or form-encoded. */
function keyVariants(apiKey: string): string[] {
  const variants = [apiKey];
  try {
    variants.push(encodeURIComponent(apiKey));
  } catch {
    // A lone surrogate cannot be percent-encoded; the raw form still applies.
  }
  variants.push(new URLSearchParams({ k: apiKey }).toString().slice(2));
  return [...new Set(variants)];
}

/**
 * Removes the key (raw, percent-encoded, or form-encoded) and anything shaped
 * like a long token, then reduces the text to one short line of printable ASCII.
 */
export function redact(text: string, apiKey: string): string {
  let out = text;
  for (const variant of keyVariants(apiKey))
    if (variant.length >= MIN_REDACTABLE_KEY)
      out = out.split(variant).join("[redacted]");
  return out
    .replace(/[A-Za-z0-9_-]{24,}/g, "[redacted]")
    .replace(/[^\x20-\x7e]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

/** Best-effort extraction of the raw reason from an error envelope. Never displayed unredacted. */
export function errorReason(json: unknown): string {
  if (!json || typeof json !== "object") return "";
  const raw = json as Record<string, unknown>;
  for (const key of ["reason", "message", "detail", "error"]) {
    const value = raw[key];
    if (typeof value === "string") return value.slice(0, 2000);
  }
  return "";
}

/** Maps an error reply to a fixed, actionable message. */
export function mapFailure(
  httpStatus: number,
  json: unknown,
  apiKey: string,
  messages: CallMessages,
): Failure {
  // Classify on the original text; only the redacted form is ever displayed.
  const original = errorReason(json);
  const lowered = original.toLowerCase();
  const reason = original ? redact(original, apiKey) : "";
  // Reoon's own words are more specific than the status code, so text is
  // matched first. Rate limits come before credits so "limit exceeded" is not
  // read as an empty balance.
  if (httpStatus === 429 || /rate.?limit|too many/.test(lowered))
    return { ok: false, httpStatus, message: RATE_LIMITED };
  if (
    /invalid api.?key|api.?key (is )?(invalid|not active|missing|not provided)|unauthori[sz]ed/.test(
      lowered,
    )
  )
    return { ok: false, httpStatus, message: KEY_REJECTED };
  if (
    /no (remaining )?credits|out of credits|insufficient (credits|balance)|credits? (exhausted|depleted)|not enough credits/.test(
      lowered,
    )
  )
    return { ok: false, httpStatus, message: NO_CREDITS };
  if (httpStatus === 401 || httpStatus === 403)
    return { ok: false, httpStatus, message: KEY_REJECTED };
  if (httpStatus === 402) return { ok: false, httpStatus, message: NO_CREDITS };
  return {
    ok: false,
    httpStatus,
    message: reason
      ? `Reoon returned an error (HTTP ${httpStatus}): ${reason}. No result. ${messages.retryHint}`
      : `Reoon returned HTTP ${httpStatus}. No result. ${messages.retryHint}`,
  };
}

/**
 * For a 2xx reply that did not normalize into a result: an error envelope such
 * as {"status":"error","reason":"..."} is mapped; anything else is unexpected.
 */
export function unexpectedReply(
  httpStatus: number,
  json: unknown,
  apiKey: string,
  messages: CallMessages,
): Failure {
  if (json && typeof json === "object") {
    const status = (json as Record<string, unknown>).status;
    if (status === "error" || errorReason(json))
      return mapFailure(httpStatus, json, apiKey, messages);
  }
  return { ok: false, httpStatus, message: messages.unexpected };
}

/**
 * Reads at most `max` bytes of the body. Returns null, and cancels the stream,
 * as soon as the body grows past the cap, so an oversized reply is never
 * buffered in full. Stream errors (abort, timeout) propagate to the caller.
 */
async function readCapped(
  response: Response,
  max: number,
): Promise<string | null> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

export type ReoonRequest = {
  /** Full request URL, including the key. Never returned or logged. */
  url: string;
  apiKey: string;
  timeoutMs: number;
  messages: CallMessages;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
};

/** A 2xx reply's parsed JSON (undefined if the body was not JSON), or a failure. */
export type ReoonReply =
  { ok: true; httpStatus: number; json: unknown } | Failure;

/** Sends one GET to Reoon. Never throws and never retries. */
export async function requestReoon(request: ReoonRequest): Promise<ReoonReply> {
  const { apiKey, messages } = request;
  const fetchImpl = request.fetchImpl ?? fetch;

  // Fixed messages only: `error.message` can embed the key-bearing URL.
  const transportFailure = (error: unknown): Failure => {
    if (request.signal?.aborted)
      return { ok: false, message: messages.cancelled };
    const name = error instanceof Error ? error.name : "";
    if (name === "TimeoutError" || name === "AbortError")
      return { ok: false, message: messages.timeout };
    return { ok: false, message: NETWORK_ERROR };
  };

  const timeout = AbortSignal.timeout(request.timeoutMs);
  const signal =
    request.signal && typeof AbortSignal.any === "function"
      ? AbortSignal.any([timeout, request.signal])
      : timeout;

  let response: Response;
  try {
    response = await fetchImpl(request.url, {
      method: "GET",
      headers: { Accept: "application/json" },
      redirect: "error",
      signal,
    });
  } catch (error) {
    return transportFailure(error);
  }

  // Read the body separately from parsing it, so an abort or timeout while the
  // body downloads is reported as one, not as a malformed reply.
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) {
    await response.body?.cancel().catch(() => {});
    return {
      ok: false,
      httpStatus: response.status,
      message: messages.unexpected,
    };
  }
  let text: string | null;
  try {
    text = await readCapped(response, MAX_BODY_BYTES);
  } catch (error) {
    return transportFailure(error);
  }
  if (text === null)
    return {
      ok: false,
      httpStatus: response.status,
      message: messages.unexpected,
    };

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }

  if (!response.ok) return mapFailure(response.status, json, apiKey, messages);
  return { ok: true, httpStatus: response.status, json };
}
