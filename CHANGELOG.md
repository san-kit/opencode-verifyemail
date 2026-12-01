# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.1.0] - 2026-12-01

### Added

- `verifyemail_balance` tool: reports whether the Reoon API key is active and how many daily and
  instant credits are left. Free (Reoon does not charge for it) and verifies no email. It has its
  own permission action, `verifyemail_balance`.

### Changed

- A `verifyemail` deny rule for every address (`"resource": "*"`) now hides the tool from the
  model, instead of letting the model call it and be refused.
- Reoon's "API key not provided." reply is now reported as a rejected key.

## [1.0.0] - 2026-12-01

### Added

- `verifyemail` tool: verifies one email address per call with Reoon's power mode and returns
  Reoon's status, a 0-100 score, the individual checks, and a `verdict` summary
  (`deliverable`, `risky`, `undeliverable`, `unknown`).
- "Reoon Email Verifier" integration in `/connect` (API key), with `REOON_API_KEY` as a fallback.
- `verifyemail` permission action, so users can ask before, or deny, verification per address or
  domain.
- Validation before any request: multiple addresses, display names, IP-literal domains, invisible
  characters, and other undeliverable forms are rejected without spending a credit.
- Hardening: redirects refused, the reply capped at 64 KB, only documented fields returned, and the
  API key kept out of every result and error.

[Unreleased]: https://github.com/san-kit/opencode-verifyemail/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/san-kit/opencode-verifyemail/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/san-kit/opencode-verifyemail/releases/tag/v1.0.0
