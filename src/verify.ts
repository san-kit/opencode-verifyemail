/**
 * Pure verification logic: input validation, request building, the Reoon call,
 * and response normalization. Nothing here touches OpenCode, so it is fully
 * unit-testable with a mocked `fetch`.
 *
 * Security notes:
 * - Reoon only accepts the API key as a query parameter. The request URL is
 *   therefore secret-bearing: it is never logged, returned, or placed in an
 *   error message.
 * - Every field in the result is copied from a whitelist and type-checked, so
 *   nothing the remote side (or DNS, for MX records) sends is passed through
 *   verbatim. Error reasons are redacted and reduced to short ASCII.
 * - Redirects are refused (the URL carries the key) and the reply body is
 *   capped at 64 KB while streaming.
 */

export const REOON_ENDPOINT = "https://emailverifier.reoon.com/api/v1/verify";
/** Power mode can take more than a minute on slow mail servers. */
export const REQUEST_TIMEOUT_MS = 120_000;
export const MAX_EMAIL_LENGTH = 254;
const MAX_LOCAL_LENGTH = 64;
const MAX_MX_RECORDS = 10;
const MAX_MX_LENGTH = 255;

/* ------------------------------------------------------------------ */
/* input validation                                                    */
/* ------------------------------------------------------------------ */

export type EmailCheck =
  { ok: true; email: string } | { ok: false; message: string };

const MAX_DOMAIN_LENGTH = 253;
const SEPARATORS_RE = /[\s,;]/;
/** Display-name syntax, quoting, comments, IP literals, and non-whitespace control characters. */
const FORBIDDEN_RE = /[<>()"\\[\]\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
/**
 * Unquoted local part: RFC 5322 `atext` plus dots, and letters, marks, and
 * digits from any script (RFC 6531). Being a whitelist, it also rejects
 * invisible format characters such as zero-width spaces and bidi overrides,
 * which could make the address look different from what is sent.
 */
const LOCAL_RE = /^[\p{L}\p{M}\p{N}!#$%&'*+/=?^_`{|}~.-]+$/u;
/** One DNS label in any script: no leading/trailing hyphen, at most 63 characters. */
const LABEL_RE =
  /^[\p{L}\p{M}\p{N}](?:[\p{L}\p{M}\p{N}-]{0,61}[\p{L}\p{M}\p{N}])?$/u;

const ONE_PER_CALL =
  "verifyemail checks exactly one email address per call. Remove spaces, commas, and semicolons and call the tool once per address.";

/**
 * Validates that `raw` is exactly one plausible email address. This is a cheap
 * pre-flight that keeps malformed or multi-address input from spending credits;
 * Reoon still performs the authoritative check.
 */
export function validateSingleEmail(raw: unknown): EmailCheck {
  if (typeof raw !== "string")
    return { ok: false, message: "email must be a string." };
  const email = raw.trim();
  if (!email) return { ok: false, message: "email must not be empty." };
  if (FORBIDDEN_RE.test(email))
    return {
      ok: false,
      message:
        "email must be a bare address such as name@example.com, without display names, angle brackets, quotes, comments, or IP-literal domains.",
    };
  if (SEPARATORS_RE.test(email)) return { ok: false, message: ONE_PER_CALL };
  if (email.length > MAX_EMAIL_LENGTH)
    return {
      ok: false,
      message: `email is longer than ${MAX_EMAIL_LENGTH} characters.`,
    };
  const parts = email.split("@");
  if (parts.length !== 2)
    return {
      ok: false,
      message: "email must contain exactly one @ sign, e.g. name@example.com.",
    };
  const [local, domain] = parts;
  if (!local || local.length > MAX_LOCAL_LENGTH)
    return {
      ok: false,
      message: `The part before @ must be 1-${MAX_LOCAL_LENGTH} characters.`,
    };
  if (!LOCAL_RE.test(local))
    return {
      ok: false,
      message:
        "The part before @ contains characters that are not allowed in an email address.",
    };
  // Certain to be invalid, and Reoon would still bill for reporting it.
  if (/^\.|\.$|\.\./.test(local))
    return {
      ok: false,
      message:
        "The part before @ cannot start or end with a dot or contain consecutive dots.",
    };
  const labels = domain.split(".");
  if (
    domain.length > MAX_DOMAIN_LENGTH ||
    labels.length < 2 ||
    !labels.every((label) => LABEL_RE.test(label)) ||
    /^\d+$/.test(labels[labels.length - 1])
  )
    return {
      ok: false,
      message: "The domain after @ must look like example.com.",
    };
  return { ok: true, email };
}

/* ------------------------------------------------------------------ */
/* request                                                             */
/* ------------------------------------------------------------------ */

/**
 * Builds the GET URL. `URLSearchParams` percent-encodes the address, so a `+`
 * in `name+tag@example.com` is sent as `%2B` and not decoded to a space.
 * Power mode is always used.
 */
export function buildVerifyUrl(email: string, apiKey: string): string {
  const url = new URL(REOON_ENDPOINT);
  url.searchParams.set("email", email);
  url.searchParams.set("key", apiKey);
  url.searchParams.set("mode", "power");
  return url.toString();
}

/* ------------------------------------------------------------------ */
/* response                                                            */
/* ------------------------------------------------------------------ */

export type Verdict = "deliverable" | "risky" | "undeliverable" | "unknown";

export type VerifyResult = {
  email: string;
  status: string;
  verdict: Verdict;
  recommendation: string;
  overall_score: number | null;
  is_safe_to_send: boolean | null;
  is_deliverable: boolean | null;
  is_valid_syntax: boolean | null;
  is_disposable: boolean | null;
  is_role_account: boolean | null;
  is_catch_all: boolean | null;
  is_disabled: boolean | null;
  is_spamtrap: boolean | null;
  is_free_email: boolean | null;
  has_inbox_full: boolean | null;
  can_connect_smtp: boolean | null;
  mx_accepts_mail: boolean | null;
  /** From the requested address, never from the reply. */
  username: string;
  /** From the requested address, never from the reply. */
  domain: string;
  mx_records: string[];
  /** The mode Reoon reports it ran. Always requested as "power"; null if Reoon did not say. */
  verification_mode: "power" | "quick" | null;
};

const BOOLEAN_FIELDS = [
  "is_safe_to_send",
  "is_deliverable",
  "is_valid_syntax",
  "is_disposable",
  "is_role_account",
  "is_catch_all",
  "is_disabled",
  "is_spamtrap",
  "is_free_email",
  "has_inbox_full",
  "can_connect_smtp",
  "mx_accepts_mail",
] as const;

const STATUS_VERDICT: Record<string, [Verdict, string]> = {
  safe: ["deliverable", "Safe to send."],
  invalid: ["undeliverable", "Do not send: the address is invalid."],
  disabled: ["undeliverable", "Do not send: the mailbox is disabled."],
  disposable: [
    "undeliverable",
    "Do not accept: this is a disposable/temporary address.",
  ],
  spamtrap: ["undeliverable", "Do not send: this looks like a spam trap."],
  catch_all: [
    "risky",
    "Risky: the domain accepts all addresses, so the mailbox cannot be confirmed.",
  ],
  role_account: [
    "risky",
    "Risky: this is a role account (e.g. info@, support@), not a person.",
  ],
  inbox_full: [
    "risky",
    "Risky: the inbox is full and mail may bounce for now.",
  ],
  unknown: [
    "unknown",
    "Could not be determined. Treat as unverified; do not assume it is valid.",
  ],
};

function bool(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/** A plain hostname, as found in MX records. Rejects spaces, quotes, and markup. */
const HOSTNAME_RE = /^[^\s<>"'`@/\\]+(\.[^\s<>"'`@/\\]+)*\.?$/u;

function hostname(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_MX_LENGTH) return null;
  return HOSTNAME_RE.test(trimmed) ? trimmed : null;
}

/**
 * Copies the documented fields out of Reoon's JSON; returns null if it is not
 * a verify response.
 *
 * `email`, `username`, and `domain` come from the address we validated and sent,
 * not from the reply, so remote text cannot reach the model through them.
 * `status` is accepted only if it is one Reoon documents; anything else is
 * reported as "unrecognized".
 */
export function normalizeResult(
  json: unknown,
  requestedEmail: string,
): VerifyResult | null {
  if (!json || typeof json !== "object" || Array.isArray(json)) return null;
  const raw = json as Record<string, unknown>;
  if (typeof raw.email !== "string" || typeof raw.status !== "string")
    return null;
  // An error envelope that happens to carry an `email` field is not a result.
  if (raw.status === "error") return null;

  const known = Object.hasOwn(STATUS_VERDICT, raw.status);
  const status = known ? raw.status : "unrecognized";
  const [verdict, recommendation] = known
    ? STATUS_VERDICT[status]
    : (["unknown", "Unrecognized status. Treat as unverified."] as [
        Verdict,
        string,
      ]);
  const score =
    typeof raw.overall_score === "number" && Number.isFinite(raw.overall_score)
      ? Math.min(100, Math.max(0, Math.round(raw.overall_score)))
      : null;
  const mx = Array.isArray(raw.mx_records)
    ? raw.mx_records
        .map(hostname)
        .filter((record): record is string => record !== null)
        .slice(0, MAX_MX_RECORDS)
    : [];
  const at = requestedEmail.lastIndexOf("@");

  const result: VerifyResult = {
    email: requestedEmail,
    status,
    verdict,
    recommendation,
    overall_score: score,
    username: requestedEmail.slice(0, at),
    domain: requestedEmail.slice(at + 1),
    mx_records: mx,
    verification_mode:
      raw.verification_mode === "power" || raw.verification_mode === "quick"
        ? raw.verification_mode
        : null,
  } as VerifyResult;
  for (const field of BOOLEAN_FIELDS) result[field] = bool(raw[field]);
  return result;
}

/* ------------------------------------------------------------------ */
/* the call                                                            */
/* ------------------------------------------------------------------ */

export type VerifyOutcome =
  | { ok: true; result: VerifyResult }
  | { ok: false; message: string; httpStatus?: number };

const NO_AUTO_RETRY =
  "Do not retry automatically; the call may have used a credit.";
const GENERIC_ERROR = `Reoon could not verify this email (unexpected response). No result. ${NO_AUTO_RETRY}`;
const KEY_REJECTED =
  'Reoon rejected the API key. Run /connect and choose "Reoon Email Verifier", or fix REOON_API_KEY. Do not retry until fixed.';

function buildSignal(external?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  if (external && typeof AbortSignal.any === "function")
    return AbortSignal.any([timeout, external]);
  return timeout;
}

/**
 * Best-effort extraction of a reason from an error envelope. The key is
 * redacted and the text reduced to short printable ASCII, because it is remote
 * text that ends up in front of the model.
 */
function errorReason(json: unknown): string {
  if (!json || typeof json !== "object") return "";
  const raw = json as Record<string, unknown>;
  for (const key of ["reason", "message", "detail", "error"]) {
    const value = raw[key];
    if (typeof value === "string") return value.slice(0, 2000);
  }
  return "";
}

/** Shorter values are not secrets worth matching, and would mangle ordinary words. */
const MIN_REDACTABLE_KEY = 8;

/**
 * Removes the key (raw or URL-encoded) and anything shaped like a long token,
 * then reduces the text to one short line of printable ASCII.
 */
export function redact(text: string, apiKey: string): string {
  let out = text;
  for (const variant of new Set([apiKey, encodeURIComponent(apiKey)]))
    if (variant.length >= MIN_REDACTABLE_KEY)
      out = out.split(variant).join("[redacted]");
  return out
    .replace(/[A-Za-z0-9_-]{24,}/g, "[redacted]")
    .replace(/[^\x20-\x7e]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

const RATE_LIMITED =
  "Reoon rate-limited this request. Wait before trying again; do not retry immediately.";

function mapFailure(
  httpStatus: number,
  json: unknown,
  apiKey: string,
): VerifyOutcome {
  // Classify on the original text; only the redacted form is ever displayed.
  const original = errorReason(json);
  const lowered = original.toLowerCase();
  const reason = original ? redact(original, apiKey) : "";
  const noCredits: VerifyOutcome = {
    ok: false,
    httpStatus,
    message:
      "Reoon reports no credits left. Tell the user to top up their Reoon account. Do not retry.",
  };
  // Reoon's own words are more specific than the status code, so text is
  // matched first. Rate limits come before credits so "limit exceeded" is not
  // read as an empty balance.
  if (httpStatus === 429 || /rate.?limit|too many/.test(lowered))
    return { ok: false, httpStatus, message: RATE_LIMITED };
  if (
    /invalid api.?key|api.?key (is )?(invalid|not active|missing)|unauthori[sz]ed/.test(
      lowered,
    )
  )
    return { ok: false, httpStatus, message: KEY_REJECTED };
  if (/credit|balance|insufficient/.test(lowered)) return noCredits;
  if (httpStatus === 401 || httpStatus === 403)
    return { ok: false, httpStatus, message: KEY_REJECTED };
  if (httpStatus === 402) return noCredits;
  return {
    ok: false,
    httpStatus,
    message: reason
      ? `Reoon returned an error (HTTP ${httpStatus}): ${reason}. No result. ${NO_AUTO_RETRY}`
      : `Reoon returned HTTP ${httpStatus}. No result. ${NO_AUTO_RETRY}`,
  };
}

const MAX_BODY_BYTES = 64 * 1024;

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

/**
 * Verifies one address in power mode. Never throws and never retries: every
 * call may be billed.
 */
export async function verifyEmail(
  email: string,
  apiKey: string,
  options: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<VerifyOutcome> {
  const fetchImpl = options.fetchImpl ?? fetch;

  // Fetch errors are mapped to fixed messages. `error.message` is never
  // included: some runtimes embed the request URL, which contains the API key.
  const transportFailure = (error: unknown): VerifyOutcome => {
    if (options.signal?.aborted)
      return {
        ok: false,
        message: "Verification was cancelled before it finished. No result.",
      };
    const name = error instanceof Error ? error.name : "";
    if (name === "TimeoutError" || name === "AbortError")
      return {
        ok: false,
        message: `Reoon did not answer within ${REQUEST_TIMEOUT_MS / 1000}s (power mode can be slow for some mail providers). No result. Do not retry immediately.`,
      };
    return {
      ok: false,
      message:
        "Could not reach Reoon (network error). No result. Check the connection before retrying.",
    };
  };

  let response: Response;
  try {
    response = await fetchImpl(buildVerifyUrl(email, apiKey), {
      method: "GET",
      headers: { Accept: "application/json" },
      // The URL carries the key; never let a redirect forward it elsewhere.
      redirect: "error",
      signal: buildSignal(options.signal),
    });
  } catch (error) {
    return transportFailure(error);
  }

  // Read the body separately from parsing it, so an abort or timeout while the
  // body downloads is reported as one, not as a malformed reply.
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) {
    await response.body?.cancel().catch(() => {});
    return { ok: false, httpStatus: response.status, message: GENERIC_ERROR };
  }
  let text: string | null;
  try {
    text = await readCapped(response, MAX_BODY_BYTES);
  } catch (error) {
    return transportFailure(error);
  }
  if (text === null)
    return { ok: false, httpStatus: response.status, message: GENERIC_ERROR };

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }

  if (!response.ok) return mapFailure(response.status, json, apiKey);

  const result = normalizeResult(json, email);
  if (result) return { ok: true, result };

  // 200 with an error envelope, e.g. {"status":"error","reason":"..."}.
  if (json && typeof json === "object") {
    const status = (json as Record<string, unknown>).status;
    if (status === "error" || errorReason(json))
      return mapFailure(200, json, apiKey);
  }
  return { ok: false, httpStatus: response.status, message: GENERIC_ERROR };
}
