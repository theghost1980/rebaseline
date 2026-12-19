# Changelog

## Versions

- **Betas** are published as `0.1.0-beta.N` under the npm `beta` tag, so you run them with `npx rebaseline@beta`. Until `0.1.0`, the `latest` tag also points to the newest beta.
- **Between betas**, commands and options may still change. Every change is listed here.
- **`0.1.0`** is published as `latest` once beta testers have used rebaseline on their own projects and no serious bug is open. A serious bug is one that writes to the wrong file or loses data, breaks `review` or `pull`, or makes rebaseline fail on a supported system.
- **After `0.1.0`**, while the version is `0.x`, a minor version (`0.2.0`) can change behavior and a patch version (`0.1.1`) only fixes bugs.

## 0.1.0-beta.3 (2026-12-19)

- Reviewing a report again after accepting some of its screenshots no longer offers to write them over an identical baseline of another project, screenshot or system. The baseline that already holds the accepted image is used, or the screenshot cannot be accepted when nothing tells the files apart. Thanks to @Lootjs for the report and the fix (#20).

## 0.1.0-beta.2 (2026-11-02)

- `review --report` also takes the zip of a report artifact, as downloaded from a workflow run page, so a CI run can be reviewed without the GitHub CLI. The zip is extracted to a temporary folder that is removed afterwards.
- `review --report` finds the report in a subfolder, as in an extracted artifact.
- When the GitHub CLI is missing or not signed in, `pull` says how to review the run without it.

## 0.1.0-beta.1 (2026-10-27)

- The review page shows the rebaseline logo, also as the icon of its browser tab, and links to the beta feedback discussion, npm and GitHub in its help and in the message at the end.

## 0.1.0-beta.0 (2026-10-27)

First public beta.

- `review`: reviews a local Playwright HTML report in the browser and writes the screenshots you accept to their baseline files. `--run` runs the tests first.
- `pull`: does the same with the report of a GitHub Actions run, chosen from the current branch, a pull request (`--pr`) or a run (`--run`). Sharded reports are joined.
- Baselines are found by content, so any `snapshotPathTemplate` works. Git LFS pointers are supported.
- Playwright 1.40 to 1.64, Node.js 22 or newer, on macOS, Windows and Linux.
