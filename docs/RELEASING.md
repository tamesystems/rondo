# Releasing Rondo

How a build gets its version, and how to release one. `JDE_CLASSIC_PAGES.md` covers uploading the zip.

## Before the first release

The version comes from git (`scripts/build-version.ts`), and the page shows it in its header. Git
must be on the terminal's PATH, with the Node and pnpm versions `package.json` names. On Windows,
install Git for Windows with "Git from the command line and also from 3rd-party software", then open
a new terminal; one opened before the install won't find git.

- **Where to build.** A local NTFS drive, outside OneDrive if you can. A release is saved through a
  hard link, so it can't be replaced; FAT32 and exFAT drives, and some network shares, can't make
  one, and packaging says so. `pnpm run mutation` also needs `node_modules` on a local drive.
- **Chrome or Edge.** Packaging runs the real-browser smoke and config-isolation checks. Install
  Chrome, or set `CHROME_PATH`; Windows can use Edge when Chrome is absent.
- **The copy folder.** Set `E1_PAGES_RELEASE_COPY_DIR` in `.env.local`, in single quotes so a `#`
  or a backslash stays part of the path:
  `E1_PAGES_RELEASE_COPY_DIR='\\fileserver\rondo-releases'` or
  `E1_PAGES_RELEASE_COPY_DIR='C:\Users\you\OneDrive - Company\Rondo releases'`. The folder must
  exist already, so a share that isn't connected stops the release rather than becoming a local
  folder. A mapped drive can be missing in an administrator terminal; a `\\server\share` path
  isn't. A copy never replaces a file already there: if the name is taken by a different file, it
  stops and says so. A copy is only backed up once the share or OneDrive has synced it, so check it
  shows as synced. On a machine with no share, use `--no-copy`.
- **One person releases.** Version numbers come from this clone's tags. There's no remote yet; once
  there is, fetch tags before releasing, and push each tag (`pnpm release` prints the command).

## Releasing

Release from an up-to-date `main` with everything committed. These work in PowerShell, cmd, and
Bash alike:

```sh
pnpm release
pnpm release patch
```

The first changes nothing: it shows the latest release, what each choice would make, and where
copies go. The second releases. Use `patch` for fixes, `minor` for new behavior, and `major` for
changes people must prepare for. The first release is usually `pnpm release major`, which makes 1.0.0.

A release:

1. Refuses unless git works, this is `main`, nothing is uncommitted, the commit isn't released, the
   newest release is in this branch's history, and the copy folder can be reached.
2. Runs every check and test, then `mutation --changed` since the nearest reachable release tag
   (the full list before the first tag, and for changes to tests or tooling). If HEAD or the tree
   changed while they ran, it stops. It checks again between the build and the package. Don't edit or build in this clone while a release runs:
   an edit undone before that check, or a change to `dist/`, would go unnoticed.
3. Tags the commit it checked. The tag's notes are the commit subjects since the last release, merges
   left out; `git show v1.2.1` reads them back.
4. Builds from the tag, runs Chrome smoke and the production-config sentinel check, then packages.
   If that fails, it removes the tag and says whether that worked.
   Once the zip is saved, the release stands with its tag, whatever fails after; `finish` completes
   it.
5. Writes `release/<zip>.sha256` beside the zip, copies both to the copy folder, and prints the
   upload step.

`--dry-run` stops after step 2: nothing is tagged, built, packaged, or copied.

- **Candidates.** `pnpm release minor --rc` makes `1.3.0-rc.1`, then `rc.2`. When one passes,
  `pnpm release minor` releases `1.3.0`, from the candidate's own commit if nothing has changed.
- **What's deployed.** Read the version in the page's header, or use **Download** on the page in
  EnterpriseOne and find `studio-version` in its `home.html`.
- **Checking a zip.** In PowerShell, `Get-FileHash -Algorithm SHA256 <zip>`; in cmd,
  `certutil -hashfile <zip> SHA256`. Compare the result with the first word of `<zip>.sha256`,
  ignoring case.

## When something goes wrong

- **If a release stops partway**, run `pnpm release finish` on the tagged commit. If `main` has moved
  on, check the tag out first: `git switch --detach v1.2.1`. A zip already saved is only copied; a
  missing one is built again, which needs a clean tree. `pnpm release` says when a tag has no zip.
- **After Ctrl+C or a crash**, the next run may say another release is running, and give the
  process number in `release/.release.lock`. Make sure that process is gone (Windows:
  `tasklist /FI "PID eq <number>"`), delete the lock file, then run `pnpm release` to see where
  things stand.
- **If the version is unknown**, packaging refuses and prints git's reason. On Windows that is
  usually git missing from this terminal's PATH, or git distrusting a folder another user created;
  git's message names the `git config --global --add safe.directory` command for that folder.

## Versions

- **Release tags.** A release is a tag `vX.Y.Z`. A candidate is any SemVer prerelease of it, such as
  `v1.2.0-rc.1` or `v1.2.0-beta`. Every `v`-and-a-digit tag on the commit being built, or on the
  release it follows, must be one of those, or the build stops. Between releases a build is named for
  its place after the last tag, such as `1.2.0+3.800c695` (three commits on, at 800c695); before any
  tag, `0.0.0+800c695`. Uncommitted changes, new files included, add `dirty`, as in `1.2.0+dirty`.
- **One release per commit.** A candidate and its release may share a commit, and the release wins
  over any number of candidates. Two releases on one commit stop the build, and so do two
  candidates with no release.
- **Never move or reuse a delivered tag.** Fix forward with a new version. `pnpm run package`
  refuses to replace a release's zip with different bytes, which settings in `.env.local` (such as
  the documentation links) can cause even when git is clean, so settle those before packaging a
  release. A dirty build is a scratch build and is replaced.
- **File names.** Dots in the version become underscores in the zip's name, in case EnterpriseOne
  holds an upload's own name to one extension. `home.html` keeps the real version.
- **Keep what you deliver.** `release/` is git-ignored and local, so copy each delivered zip
  somewhere backed up. To roll back, upload the previous one again.
- **Full history.** A shallow clone may not see the last tag and calls the build `0.0.0+<commit>`.
  CI fetches all history for this reason.
- **`pnpm dev`** reads the version when it starts, so restart it to see a new one.
- **By hand.** `pnpm release` only automates these steps:
  `git tag -a v1.2.0 -m v1.2.0`, then `pnpm run package` on a clean tree, where
  `git status --porcelain=v1 --untracked-files=normal --ignore-submodules=none` prints nothing.
