# Release lane

A merge to `main` is the release. `.github/workflows/release.yml` derives every
package version from the commits since its highest `<package>@<version>` tag, so
nothing here takes a version from a human and nothing is committed.

## Push

On every push to `main`, `node scripts/derive-release.mjs --all` lists each
package whose history has a releasable commit, with its derived version and tag.
A package with no releasable commit is skipped; when every package is skipped
the run prints `nothing to release` and exits 0.

Per package, in its own job, in this order:

1. derive the version from the commits since its highest tag,
2. refuse a version that moved since the plan,
3. skip the package when `<package>@<version>` already exists (a tag is never
   moved),
4. install, then close the package changelog at the derived version,
5. write the derived version into the package manifest and the lockfile
   workspace entry (the root index is static),
6. build, test, pack and cleanroom-install the tarballs,
7. assert the manifest and lockfile cells carry the version and the root
   index cell stays static (no version literal),
8. tag `<package>@<version>` at the pushed commit,
9. publish over OIDC with provenance,
10. verify the version on the registry,
11. restore every tracked file and prove `git status --porcelain` is empty.

Steps 4-5 run only in the runner: the tarball carries the closed changelog and
the derived version, but the commit, the index and the lockfile on `main` are
byte-identical to the pushed commit. No commit, no PR, no dispatch.

A refusal at the derivation, a version mismatch with the plan, or an existing
tag stops that package only: the job records the outcome and the other packages
carry on. The run's summary names every package as `released`,
`would release (dry run)`, `skipped (tag exists)` or `refused`. A failure past
the refusal - a broken build, a failed publish - still fails the run.

Legs run one at a time, because each one pushes a tag.

## Dispatch

`workflow_dispatch` is the escape hatch, not the normal lane:

- no package releases every package with a pending release (the same plan as a
  push),
- a package name forces that single package,
- `dry_run` (default on) runs the whole lane through the pack and a
  `npm publish --dry-run`, and stops before the tag and the publish.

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
node scripts/derive-release.mjs --all      # what a push to main would release
node scripts/derive-release.mjs --tag-exists '@nathwn12/janua@0.3.1'  # 0: exists, skip
node scripts/cleanroom.mjs --check         # harness green and red-on-broken
npm run build && node scripts/cleanroom.mjs
```

## Recovery checklist: orphan tag after a failed publish

The lane tags `<package>@<version>` before it publishes (steps 8 and 9). A
publish failure after step 8 leaves an orphan tag: the tag exists, but the
registry does not have the version.

1. `ENEEDAUTH` on publish means the release job's `setup-node` step lacks
   `registry-url`. Keep that step on Node 24 as well: the Node 22 downgrade
   shipped npm 10, which cannot do trusted publishing (`ENEEDAUTH` without
   the registry URL, `E404` on the publish PUT with it). Node 24 ships npm 11
   and published `oc-title@0.2.9` through the same lane.
2. Delete the orphan tag before pushing the fix:
   `git push origin :refs/tags/<package>@<version>`, delete the local tag with
   `git tag -d <package>@<version>` if it exists, and confirm
   `git ls-remote --tags origin refs/tags/<package>@<version>` prints nothing.
3. Run `node scripts/derive-release.mjs --all` and confirm it derives the
   intended version from the previous base tag. Then commit and push the fix
   and watch the release run the push triggers.
4. Never re-run or re-dispatch while the orphan tag exists: derivation skips
   any package whose tag already exists, so the run goes green and releases
   nothing.

