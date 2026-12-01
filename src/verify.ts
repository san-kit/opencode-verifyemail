/**
 * Email verification: input validation, request building, and response
 * normalization. Nothing here touches OpenCode, so it is fully unit-testable
 * with a mocked `fetch`. The HTTP call and its key-handling guarantees live in
 * `reoon.ts`.
 *
 * Every field in the result is copied from a whitelist and type-checked, so
 * nothing the remote side (or DNS, for MX records) sends is passed through
 * verbatim.
 */

import {
  REOON_API_BASE,
  requestReoon,
  unexpectedReply,
  type CallMessages,
} from "./reoon.ts";

export const REOON_ENDPOINT = `${REOON_API_BASE}/verify`;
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

const VERIFY_MESSAGES: CallMessages = {
  timeout: `Reoon did not answer within ${REQUEST_TIMEOUT_MS / 1000}s (power mode can be slow for some mail providers). No result. Do not retry immediately.`,
  cancelled: "Verification was cancelled before it finished. No result.",
  unexpected:
    "Reoon could not verify this email (unexpected response). No result. Do not retry automatically; the call may have used a credit.",
  retryHint: "Do not retry automatically; the call may have used a credit.",
};

/**
 * Verifies one address in power mode. Never throws and never retries: every
 * call may be billed.
 */
export async function verifyEmail(
  email: string,
  apiKey: string,
  options: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<VerifyOutcome> {
  const reply = await requestReoon({
    url: buildVerifyUrl(email, apiKey),
    apiKey,
    timeoutMs: REQUEST_TIMEOUT_MS,
    messages: VERIFY_MESSAGES,
    ...options,
  });
  if (!reply.ok) return reply;
  const result = normalizeResult(reply.json, email);
  if (result) return { ok: true, result };
  return unexpectedReply(reply.httpStatus, reply.json, apiKey, VERIFY_MESSAGES);
}
