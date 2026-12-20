# Release lane

A `<package>@<version>` tag is the release. `.github/workflows/release.yml`
publishes that one package to npm; the `github-release` job in
`.github/workflows/ci.yml` creates the GitHub Release for the same tag. The two
workflows trigger independently on the tag push and neither needs the other.

## Tag

Derive the next version before tagging: `node scripts/derive-release.mjs --all`
lists each package's derived version from the commits since its highest tag.
Tag the derived version at that commit and push the tag.

Per package, in the npm-release job, in this order:

1. resolve the name and version from the tag; fail closed when the tag does
   not point at the checked-out commit or the version derived from the
   previous tag disagrees with the tag version,
2. verify a successful `static` CI check-run already exists for that commit
   (`gh api` check-runs); fail closed when none does,
3. install, then close the package changelog at the tag version,
4. write the tag version into the package manifest and the lockfile
   workspace entry (the root index is static),
5. assert the manifest and lockfile cells carry the version and the root
   index cell stays static (no version literal),
6. check the registry: when `<name>@<version>` is already published from
   this commit, skip the publish; published from a different commit fails,
7. publish over OIDC with provenance,
8. verify the registry `gitHead` for the version is this commit,
9. verify the version on the registry,
10. restore every tracked file and prove `git status --porcelain` is empty.

Steps 3-4 run only in the runner: the tarball carries the closed changelog and
the tag version, but the commit, the index and the lockfile on `main` are
byte-identical to the tagged commit. Nothing is committed.

## Dispatch

`workflow_dispatch` is the escape hatch, one package per run:

- `package` (required) forces that single package,
- `dry_run` (default on) runs through the pack and a `npm publish --dry-run`,
- `skip_ci_gate` (default off) skips the successful-CI-check-run requirement.

A dispatch derives the version with `scripts/derive-release.mjs --prepare`;
the dispatched commit must be an ancestor of `origin/main`, and an existing
tag for the derived version at a different commit fails the run.

## Cleanroom install

`node scripts/cleanroom.mjs` packs every workspace tarball with
`--ignore-scripts`, installs them into an empty project as `file:` dependencies,
and probes each installed copy from `node_modules/<name>`: every declared entry
point exists and every `files` entry landed. `npm run cleanroom` runs it;
`npm run cleanroom:check` proves the harness itself in both directions on
fixtures, including one that must be refused.

## Proving it locally

```bash
node scripts/derive-release.mjs --check    # derivation, writer and tag fixtures
node scripts/derive-release.mjs --all      # derived versions a tag push would release
node scripts/derive-release.mjs --tag-exists '@nathwn12/janua@0.3.1'  # 0: exists
node scripts/cleanroom.mjs --check         # harness green and red-on-broken
npm run build && node scripts/cleanroom.mjs
```

## Release pages

`node scripts/check-release-pages.mjs` reads published GitHub releases through the API and fails the `ci` gate when a product has more than one page, any page's tag is not `<product>-latest`, or the `<product>-latest` page carries no asset named `<product>.apk`; `oc-phone-link` keeps one `oc-phone-link-latest` page carrying `oc-phone-link.apk`. Version tags such as `oc-phone-link@2.4.1` stay the derivation input for `scripts/derive-release.mjs` and never become release pages; each release overwrites the rolling page, and this read-only check names every offending product, page and tag without creating, editing or deleting a page or tag.

## Recovery checklist: failed publish after a tag

The tag exists before the publish starts, so a failed publish leaves the tag
in place and nothing published yet.

1. `ENEEDAUTH` on publish means the release job's `setup-node` step lacks
   `registry-url`. Keep that step on Node 24 as well: the Node 22 downgrade
   shipped npm 10, which cannot do trusted publishing (`ENEEDAUTH` without
   the registry URL, `E404` on the publish PUT with it). Node 24 ships npm 11
   and published `oc-title@0.2.9` through the same lane.
2. Fix the cause, then re-run the failed workflow run. The registry check
   makes the re-run resumable: a version already published from the tagged
   commit skips the publish and re-verifies `gitHead`.
3. Only when the tag itself names the wrong version, and nothing is
   published under it: delete it (`git push origin :refs/tags/<package>@<version>`,
   `git tag -d <package>@<version>`), confirm
   `git ls-remote --tags origin refs/tags/<package>@<version>` prints nothing,
   correct the version, and tag again. Never move a tag that a published
   version came from.
