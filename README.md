# @san-kit/opencode-verifyemail

[![npm](https://img.shields.io/npm/v/@san-kit/opencode-verifyemail)](https://www.npmjs.com/package/@san-kit/opencode-verifyemail)
[![CI](https://github.com/san-kit/opencode-verifyemail/actions/workflows/ci.yml/badge.svg)](https://github.com/san-kit/opencode-verifyemail/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Email verification for [OpenCode](https://opencode.ai) V2 using
[Reoon Email Verifier](https://www.reoon.com/email-verifier/).

It checks **one email address per call**, always in Reoon's **power mode**: the same in-depth
check as Reoon's website (syntax, disposable domains, MX records, SMTP mailbox check, catch-all,
role accounts, full or disabled inboxes, spam traps). A second, free tool reports how many Reoon
credits you have left.

Install it, run `/connect`, choose **Reoon Email Verifier**, and paste your API key. OpenCode
stores the key in its credential store; the plugin never writes it to disk.

## Requirements

- OpenCode V2 **2.2.7 or newer**.
- A Reoon account and API key (create one in the Reoon dashboard).

## Install

```sh
opencode plugin add @san-kit/opencode-verifyemail@latest
```

With `@latest`, OpenCode checks for new versions on startup and every 24 hours and updates the
plugin automatically. Without it, the installed version stays pinned until you run
`opencode plugin update`.

Or add it to `opencode.jsonc` yourself:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["@san-kit/opencode-verifyemail@latest"],
}
```

`opencode plugin add` installs globally, for every project. To use the plugin in one project only,
list it in that project's `opencode.json(c)` instead. A project can switch off a global install
with `"-opencode-verifyemail"` in its `plugins` array.

## Connect your API key

Open a session and run:

```text
/connect
```

Search for **Reoon Email Verifier**, choose **Reoon API key**, and paste your key.

If the integration does not appear, open a session first (plugins register when the location
loads) or run `/reload`.

### Environment fallback

For CI or scripts:

```sh
export REOON_API_KEY="your-reoon-api-key"
```

The environment variable takes precedence over the stored connection.

## Usage

The model calls `verifyemail` when it needs to check an address. You can also ask directly:

```text
Verify jane.doe@example.com
```

| Argument | Type   | Description                                         |
| -------- | ------ | --------------------------------------------------- |
| `email`  | string | Exactly one email address, e.g. `name@example.com`. |

Calls with several addresses (separated by commas, semicolons, or spaces) are rejected before any
request is made, so they cost nothing. To check a list, the model calls the tool once per address.

### Result

```json
{
  "email": "jane.doe@example.com",
  "status": "safe",
  "verdict": "deliverable",
  "recommendation": "Safe to send.",
  "overall_score": 98,
  "username": "jane.doe",
  "domain": "example.com",
  "mx_records": ["mx1.example.com"],
  "verification_mode": "power",
  "is_safe_to_send": true,
  "is_deliverable": true,
  "is_valid_syntax": true,
  "is_disposable": false,
  "is_role_account": false,
  "is_catch_all": false,
  "is_disabled": false,
  "is_spamtrap": false,
  "is_free_email": false,
  "has_inbox_full": false,
  "can_connect_smtp": true,
  "mx_accepts_mail": true
}
```

`status` is Reoon's own: `safe`, `invalid`, `disabled`, `disposable`, `inbox_full`, `catch_all`,
`role_account`, `spamtrap`, or `unknown`. A status Reoon adds later is reported as `unrecognized`.
`verdict` is a summary added by this plugin:

| Verdict         | Statuses                                        |
| --------------- | ----------------------------------------------- |
| `deliverable`   | `safe`                                          |
| `risky`         | `catch_all`, `role_account`, `inbox_full`       |
| `undeliverable` | `invalid`, `disabled`, `disposable`, `spamtrap` |
| `unknown`       | `unknown`, `unrecognized`                       |

`verification_mode` is the mode Reoon reports it ran (the plugin always requests `power`).
`email`, `username`, and `domain` are taken from the address you asked about. The boolean fields,
`overall_score`, and `verification_mode` are `null` when Reoon did not return them, and
`mx_records` is then `[]`.

## Check your credits

The `verifyemail_balance` tool reports whether your API key is active and how many credits are
left. It is **free**: Reoon does not charge for balance checks, and it verifies no email. Ask:

```text
How many Reoon credits do I have left?
```

It takes no arguments and returns:

```json
{
  "api_status": "active",
  "remaining_daily_credits": 513,
  "remaining_instant_credits": 136997
}
```

`api_status` is Reoon's own value for the key, normally `active`. If it is anything else, a `note`
field explains that verifications may be refused. A value Reoon did not return is `null`.

## Permissions

Verifying an address sends it to Reoon. By default the tool runs without prompting, like other
tools. You can control it with OpenCode
[permission rules](https://opencode.ai/docs/permissions) on the `verifyemail` action. The
resource is the lower-cased address.

A `deny` rule with `"resource": "*"` also hides the tool from the model, so it stops trying.

Ask before every verification:

```jsonc
{
  "permissions": [
    { "action": "verifyemail", "resource": "*", "effect": "ask" },
  ],
}
```

Never send addresses at your own domain or its subdomains:

```jsonc
{
  "permissions": [
    {
      "action": "verifyemail",
      "resource": "*@mycompany.com",
      "effect": "deny",
    },
    {
      "action": "verifyemail",
      "resource": "*@*.mycompany.com",
      "effect": "deny",
    },
  ],
}
```

The last matching rule wins, so put exceptions after broader rules. Patterns match the address
exactly as it was written, so an international domain must be matched in the same form: Unicode
(`*@münchen.de`) or punycode (`*@xn--mnchen-3ya.de`). Add both if you need to be certain.

When prompted, **Allow always** saves an allow rule for that address's domain (`*@domain`) in
OpenCode's project settings.

The balance tool has its own action, `verifyemail_balance` (resource `*`), so it can be allowed,
asked, or denied separately. Denying it hides the balance tool and leaves verification alone:

```jsonc
{
  "permissions": [
    { "action": "verifyemail_balance", "resource": "*", "effect": "deny" },
  ],
}
```

## Cost and timing

- Each verification uses Reoon credits. The plugin **never retries automatically**, and the tool
  description tells the model not to re-check an address it already verified.
- Power mode takes from a few seconds to over a minute, depending on the recipient's mail server. The
  plugin waits up to **120 seconds**, then stops with a timeout message.
- Balance checks with `verifyemail_balance` are free and take under a second (30-second limit).

## Input rules

The plugin pre-checks the address so obviously bad input never reaches Reoon. It accepts plain
addresses, including `+` tags, the full set of characters allowed before the `@` (such as
`o'brien` or `first_last`), hyphenated and international (IDN) domains, and long top-level
domains.

It rejects, without spending a credit:

- more than one address;
- display names (`Jane <jane@example.com>`), quoted local parts, and comments;
- IP addresses instead of domain names (`a@[1.2.3.4]`, `a@1.2.3.4`);
- a leading, trailing, or doubled dot before the `@`;
- domains with characters a mail domain cannot have (`_`, `:`, `/`, leading or trailing `-`);
- invisible or text-direction characters (zero-width spaces, bidi overrides).

## Troubleshooting

**`verifyemail is not connected`**: run `/connect` and choose **Reoon Email Verifier**, or set
`REOON_API_KEY`.

**`Reoon rejected the API key`**: the key is wrong, revoked, or inactive. Reconnect with
`/connect` or fix `REOON_API_KEY`. The tool does not retry.

**`Reoon reports no credits left`**: top up your Reoon account. The tool does not retry.

**`Reoon rate-limited this request`**: wait before trying again.

**Timeout**: some mail providers answer slowly. The result is unknown; do not assume the address
is valid or invalid.

**Permission denied**: a `verifyemail` or `verifyemail_balance` permission rule blocked the
call. See [Permissions](#permissions).

## How it works

1. The plugin registers a `reoon` integration with OpenCode, so it appears in `/connect`.
2. On a tool call it validates the address, reads the key (`REOON_API_KEY`, else the active
   connection), checks the `verifyemail` permission, and sends one `GET` to Reoon's verify
   endpoint with `mode=power`.
3. The reply is copied through a whitelist, type-checked and bounded, and returned as JSON.
   `email`, `username`, and `domain` come from the address you asked about, not from the reply.
4. `verifyemail_balance` reads the same key, checks the `verifyemail_balance` permission, and
   sends one `GET` to Reoon's account-balance endpoint. Both tools share one request path, so
   they get the same key protection and reply limits.

## Privacy and security

- **What the plugin sends, and where.** The address and your API key go to Reoon over HTTPS.
  Reoon's API takes both as URL query parameters, so they may appear in Reoon's own server logs.
  A balance check sends only the key. The plugin sends nothing anywhere else.
- **What else sees the address.** Like any tool call, the address you ask about and the result
  (including MX records and the verdict) become part of the conversation, which OpenCode sends to
  your model provider.
- **What is stored.** The plugin keeps no history and writes nothing to disk. Results stay in your
  OpenCode session like any other tool output. If you choose **Allow always** at a permission
  prompt, OpenCode saves a `*@domain` allow rule.
- **Key handling.** The request URL is never logged, returned, or included in an error. Redirects
  are refused, so the key-bearing URL cannot be forwarded to another host. Error reasons from
  Reoon are stripped of the key and of anything that looks like a token.
- **Untrusted replies.** Only documented fields are returned, each type-checked and length-bounded.
  The reply body is capped at 64 KB.

## Development

```sh
npm install
npm run typecheck
npm test
```

Tests use a mocked `fetch`; they never call Reoon or spend credits.

See [CHANGELOG.md](CHANGELOG.md) for release history and [RELEASING.md](RELEASING.md) for how
releases are made.

## License

MIT
