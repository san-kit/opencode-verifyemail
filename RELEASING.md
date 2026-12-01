# Releasing

Maintainer notes. This file is in the repository but not in the npm package.

Versions follow [Semantic Versioning](https://semver.org/):

- **patch** (`1.0.1`): bug fixes, wording, no behavior change for users.
- **minor** (`1.1.0`): new, backward-compatible features (a new optional input, a new result
  field).
- **major** (`2.0.0`): anything that can break users (renamed tool, removed or renamed result
  fields, changed integration ID).

Tags are `v` + the version (`v1.0.1`). The tag must match `version` in `package.json`; the release
workflow refuses anything else.

## What the workflows do

- **`ci.yml`**: on every push to `main` and every pull request, runs typecheck and tests on
  Node 22.6.0, 22, 24, and 26, and shows the package contents.
- **`release.yml`**: on a pushed `v*` tag, checks that the tag matches `package.json` and is on
  `main`, runs typecheck and tests, publishes to npm through trusted publishing (with provenance),
  and creates the GitHub Release from the matching `CHANGELOG.md` section. Versions with a `-`
  (`1.2.0-beta.1`) are published under the `next` tag and marked as pre-releases, so users on
  `@latest` are not moved to them. It skips work already done, so it is safe to re-run.

## First release (1.0.0), from your machine

npm only lets you configure trusted publishing for a package that already exists, so the first
version is published by hand.

```sh
npm login        # browser sign-in, 2-hour session
npm publish      # runs typecheck + tests first; prompts for 2FA in the browser
git push origin main
git push origin v1.0.0
```

Pushing the tag runs `release.yml`. It sees that 1.0.0 is already on npm, skips publishing, and
creates the GitHub Release.

## Turn on trusted publishing (once, right before the next release)

A new trusted-publisher configuration **expires if it does not complete a publish within 2 days**,
so set it up when you are about to release, not earlier.

On npmjs.com: **Packages → @san-kit/opencode-verifyemail → Settings → Trusted publishing → GitHub
Actions**:

| Field                | Value                                                 |
| -------------------- | ----------------------------------------------------- |
| Organization or user | `san-kit`                                             |
| Repository           | `opencode-verifyemail`                                |
| Workflow filename    | `release.yml`                                         |
| Environment name     | leave empty                                           |
| Allowed actions      | tick **npm publish** (and **npm dist-tag** if wanted) |

Then follow "Every later release" below within two days. After the first successful CI publish,
under **Settings → Publishing access**, choose **Require two-factor authentication and disallow
tokens**. CI keeps working; no token can publish the package any more.

## Every later release

1. Move the entries under `## [Unreleased]` in `CHANGELOG.md` into a new section
   `## [X.Y.Z] - YYYY-MM-DD`, and update the compare links at the bottom. Commit it.
2. Bump the version. This edits `package.json` and `package-lock.json`, commits, and creates the
   annotated tag `vX.Y.Z`:

   ```sh
   npm version patch   # or minor / major
   ```

3. Push the commit and the tag:

   ```sh
   git push origin main --follow-tags
   ```

4. Watch the **Release** run under the repository's **Actions** tab. When it is green, the new
   version is on npm with provenance and the GitHub Release exists. Users who installed with
   `@latest` get it within 24 hours.

Pre-release: `npm version prerelease --preid beta` (gives `1.1.0-beta.0`), then push as above.
Testers install it with `opencode plugin add @san-kit/opencode-verifyemail@next`.

## If something goes wrong

- **Workflow failed before publishing** (tests, tag mismatch): fix it on `main`, delete the tag
  (`git tag -d vX.Y.Z && git push origin :refs/tags/vX.Y.Z`), bump to a new version, release again.
  Do not move a tag that was already published.
- **`ENEEDAUTH` when publishing from CI**: the trusted-publisher fields on npmjs.com must match
  exactly (`san-kit`, `opencode-verifyemail`, `release.yml`), and **npm publish** must be ticked.
  An unused configuration expires after 2 days; delete it and create a new one.
- **A bad version reached npm**: publish a fixed patch version, then deprecate the bad one:
  `npm deprecate @san-kit/opencode-verifyemail@X.Y.Z "Broken, use X.Y.Z+1"`. Unpublishing is only
  possible within 72 hours and should be a last resort.

## Recommended GitHub settings

- **Settings → General**: add a description, the website
  `https://www.npmjs.com/package/@san-kit/opencode-verifyemail`, and topics `opencode`,
  `opencode-plugin`, `email-verification`, `reoon`.
- **Settings → Rules → Rulesets**: a branch ruleset for `main` (block force pushes and deletion,
  require the CI checks to pass), and a tag ruleset for `v*` (restrict creation, update, and
  deletion to you).
