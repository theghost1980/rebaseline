import { mkdirSync, readdirSync, realpathSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readReport } from '../src/core/report-reader.js';
import {
  type Baselines,
  hashFiles,
  narrowCandidates,
  narrowToPlatform,
  projectPathName,
  resolveReport,
  resolveShot,
  stripRunnerPrefix,
  toRepoPath,
} from '../src/core/resolver.js';
import { realPathOf } from '../src/lib/paths.js';
import type { Shot } from '../src/core/types.js';
import { fixtureDir, png, sha1, sha256, tempDir, writeFiles } from './helpers.js';

const PROJECT = 'fixtures/pw-project';

function listFiles(dir: string, base = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? listFiles(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name)).split(path.sep).join('/')],
  );
}

/** The saved baseline tree, indexed as if it lived at fixtures/pw-project in a repository. */
async function fixtureBaselines(): Promise<Baselines> {
  const dir = path.join(fixtureDir, 'baselines');
  const byFile = await hashFiles(dir, listFiles(dir));
  const index = new Map([...byFile].map(([hash, files]) => [hash, files.map((f) => `${PROJECT}/${f}`)]));
  return { root: tempDir(), index };
}

function shot(overrides: Partial<Shot>): Shot {
  return {
    id: 's',
    name: 'hero',
    actual: { file: 'actual.png', sha1: sha1('actual') },
    expected: { file: 'expected.png', sha1: sha1('expected') },
    diff: null,
    missingPath: null,
    ...overrides,
  };
}

describe('resolveReport with the saved Playwright 1.64.1 report', async () => {
  const report = await readReport(path.join(fixtureDir, 'report'));
  const baselines = await fixtureBaselines();
  const resolutions = resolveReport(report, baselines);

  const targetOf = (projectName: string, title: string) => {
    const failure = report.failures.find((f) => f.projectName === projectName && f.title === title);
    const id = failure?.shots[0]?.id;
    return id ? resolutions.get(id) : undefined;
  };

  it('covers baselines that share the same image', () => {
    const failure = report.failures.find((f) => f.projectName === 'default' && f.title === 'changed screenshot');
    const hash = failure?.shots[0]?.expected?.sha1 ?? '';
    expect(baselines.index.get(hash)).toHaveLength(4);
  });

  it.each([
    ['default', 'changed screenshot', 'tests/visual.spec.ts-snapshots/hero-default-win32.png'],
    ['custom', 'changed screenshot', 'tests/__screenshots__/custom/visual.spec.ts/hero.png'],
    ['default', 'auto named screenshot', 'tests/visual.spec.ts-snapshots/auto-named-screenshot-1-default-win32.png'],
    ['custom', 'auto named screenshot', 'tests/__screenshots__/custom/visual.spec.ts/auto-named-screenshot-1.png'],
    ['default', 'two screenshots in one test', 'tests/visual.spec.ts-snapshots/first-default-win32.png'],
    ['custom', 'two screenshots in one test', 'tests/__screenshots__/custom/visual.spec.ts/first.png'],
  ])('resolves the changed screenshot of %s / %s', (project, title, target) => {
    expect(targetOf(project, title)).toEqual({ status: 'resolved', kind: 'changed', target: `${PROJECT}/${target}`, via: 'tracked' });
  });

  it.each([
    ['default', 'tests/visual.spec.ts-snapshots/brand-new-default-win32.png'],
    ['custom', 'tests/__screenshots__/custom/visual.spec.ts/brand-new.png'],
  ])('resolves the new screenshot of %s from the reported path', (project, target) => {
    expect(targetOf(project, 'new screenshot')).toEqual({ status: 'resolved', kind: 'new', target: `${PROJECT}/${target}`, via: 'path' });
  });

  it('resolves every screenshot in the report', () => {
    expect([...resolutions.values()].every((r) => r.status === 'resolved')).toBe(true);
    expect(resolutions.size).toBe(8);
  });
});

describe('narrowToPlatform', () => {
  it('keeps the paths that name the system as a whole word', () => {
    const files = ['s/hero-chromium-linux.png', 's/linux/hero.png', 's/hero-chromium-win32.png', 's/hero-linuxish.png'];
    expect(narrowToPlatform(files, 'linux')).toEqual(['s/hero-chromium-linux.png', 's/linux/hero.png']);
    expect(narrowToPlatform(files, null)).toEqual([]);
  });
});

describe('stripRunnerPrefix', () => {
  it.each([
    ['Linux', '/home/runner/work/app/app/tests/a.spec.ts-snapshots/hero-chromium-linux.png'],
    ['macOS', '/Users/runner/work/app/app/tests/a.spec.ts-snapshots/hero-chromium-linux.png'],
    ['Windows', 'D:\\a\\app\\app\\tests\\a.spec.ts-snapshots\\hero-chromium-linux.png'],
    ['Windows, lower-case drive', 'd:\\a\\app\\app\\tests\\a.spec.ts-snapshots\\hero-chromium-linux.png'],
    ['Windows, another drive', 'C:\\a\\app\\app\\tests\\a.spec.ts-snapshots\\hero-chromium-linux.png'],
    ['Windows, forward slashes', 'D:/a/app/app/tests/a.spec.ts-snapshots/hero-chromium-linux.png'],
    ['job container', '/__w/app/app/tests/a.spec.ts-snapshots/hero-chromium-linux.png'],
    ['self-hosted Linux runner', '/opt/actions-runner/_work/app/app/tests/a.spec.ts-snapshots/hero-chromium-linux.png'],
    ['self-hosted Windows runner', 'C:\\actions-runner\\_work\\app\\app\\tests\\a.spec.ts-snapshots\\hero-chromium-linux.png'],
  ])('strips the %s workspace', (_name, raw) => {
    expect(stripRunnerPrefix(raw)).toBe('tests/a.spec.ts-snapshots/hero-chromium-linux.png');
  });

  it('keeps dots and dashes in repository names', () => {
    expect(stripRunnerPrefix('/home/runner/work/my.web-app/my.web-app/e2e/x.png')).toBe('e2e/x.png');
    expect(stripRunnerPrefix('D:\\a\\my.web-app\\my.web-app\\e2e\\x.png')).toBe('e2e/x.png');
  });

  it.each([
    ['a local path', '/home/alice/app/tests/x.png'],
    ['a Windows path that is not a runner workspace', 'D:\\abc\\app\\app\\x.png'],
    ['a workspace with a single repository folder', '/home/runner/work/app/x.png'],
    ['two different repository folders', '/home/runner/work/app/other/x.png'],
    ['a relative path', 'tests/x.png'],
  ])('returns null for %s', (_name, raw) => {
    expect(stripRunnerPrefix(raw)).toBeNull();
  });
});

describe('toRepoPath', () => {
  it('turns runner paths into repository paths', () => {
    expect(toRepoPath('D:\\a\\app\\app\\e2e\\shots\\x.png', tempDir())).toEqual({ path: 'e2e/shots/x.png' });
  });

  it('turns local absolute paths inside the repository into repository paths', () => {
    const root = tempDir();
    expect(toRepoPath(path.join(root, 'e2e', 'shots', 'x.png'), root)).toEqual({ path: 'e2e/shots/x.png' });
  });

  it('rejects local paths outside the repository', () => {
    const root = tempDir();
    expect(toRepoPath(path.join(path.dirname(root), 'elsewhere', 'x.png'), root)).toEqual({ reason: 'outside-repo' });
  });

  it('rejects absolute paths from another operating system', () => {
    const foreign = process.platform === 'win32' ? '/Users/alice/app/x.png' : 'C:\\Users\\alice\\app\\x.png';
    // On Windows "/Users/..." is absolute on the current drive, outside the repository too.
    expect(toRepoPath(foreign, tempDir())).toEqual({ reason: 'outside-repo' });
  });

  it('rejects relative paths and paths that climb out', () => {
    expect(toRepoPath('tests/x.png', tempDir())).toEqual({ reason: 'invalid-path' });
    expect(toRepoPath('/home/runner/work/app/app/../../etc/x.png', tempDir())).toEqual({ reason: 'invalid-path' });
  });

  it('compares real paths when the repository is reached through a link', (ctx) => {
    const base = tempDir();
    const real = path.join(base, 'real-repo');
    const link = path.join(base, 'linked-repo');
    mkdirSync(real);
    try {
      symlinkSync(real, link, 'junction');
    } catch {
      ctx.skip();
    }
    expect(toRepoPath(path.join(link, 'e2e', 'shots', 'new.png'), real)).toEqual({ path: 'e2e/shots/new.png' });
    expect(toRepoPath(path.join(real, 'e2e', 'shots', 'new.png'), link)).toEqual({ path: 'e2e/shots/new.png' });
    expect(realPathOf(path.join(link, 'not', 'there.png'))).toBe(path.join(realpathSync.native(real), 'not', 'there.png'));
  });
});

describe('resolveShot', () => {
  const root = tempDir();
  const baselines = (entries: Record<string, string[]>): Baselines => ({ root, index: new Map(Object.entries(entries)) });
  const expectedHash = sha1('expected');

  it('resolves a single match even when its name is different', () => {
    const result = resolveShot({ projectName: 'chromium' }, shot({}), baselines({ [expectedHash]: ['shots/renamed.png'] }));
    expect(result).toEqual({ status: 'resolved', kind: 'changed', target: 'shots/renamed.png', via: 'tracked' });
  });

  it('breaks ties with the project name and the screenshot name', () => {
    const files = ['a/chromium/hero.png', 'a/firefox/hero.png', 'a/chromium/logo.png'];
    expect(resolveShot({ projectName: 'firefox' }, shot({}), baselines({ [expectedHash]: files }))).toEqual({
      status: 'resolved',
      kind: 'changed',
      target: 'a/firefox/hero.png',
      via: 'tracked',
    });
  });

  it('matches project names the way Playwright writes them in paths', () => {
    const files = ['s/hero-Mobile-Chrome-linux.png', 's/hero-Desktop-Chrome-linux.png'];
    expect(resolveShot({ projectName: 'Mobile Chrome' }, shot({}), baselines({ [expectedHash]: files }))).toMatchObject({
      status: 'resolved',
      target: 's/hero-Mobile-Chrome-linux.png',
    });
  });

  it('leaves remaining ties unresolved and lists the candidates', () => {
    const files = ['a/chromium/hero.png', 'b/chromium/hero.png', 'c/firefox/hero.png'];
    expect(resolveShot({ projectName: 'chromium' }, shot({}), baselines({ [expectedHash]: files }))).toEqual({
      status: 'unresolved',
      kind: 'changed',
      reason: 'ambiguous',
      candidates: ['a/chromium/hero.png', 'b/chromium/hero.png'],
    });
  });

  it('chooses among identical baselines of several systems with the system of the report', () => {
    const files = ['s/hero-chromium-darwin.png', 's/hero-chromium-linux.png', 's/hero-chromium-win32.png'];
    const index = baselines({ [expectedHash]: files });
    expect(resolveShot({ projectName: 'chromium' }, shot({}), index, 'linux')).toEqual({
      status: 'resolved',
      kind: 'changed',
      target: 's/hero-chromium-linux.png',
      via: 'tracked',
    });
    expect(resolveShot({ projectName: 'chromium' }, shot({}), index, null)).toMatchObject({ reason: 'ambiguous', candidates: files });
  });

  describe('when a baseline already holds the actual image, as after accepting from the same report', () => {
    const actualHash = sha1('actual');

    it('does not pick the identical baseline of another project', () => {
      const index = baselines({ [expectedHash]: ['s/hero-tablet-win32.png'], [actualHash]: ['s/hero-desktop-win32.png'] });
      expect(resolveShot({ projectName: 'desktop' }, shot({}), index)).toEqual({
        status: 'resolved',
        kind: 'changed',
        target: 's/hero-desktop-win32.png',
        via: 'tracked',
      });
    });

    it('does not pick the identical baseline of another screenshot', () => {
      const index = baselines({ [expectedHash]: ['s/second-chromium-win32.png'], [actualHash]: ['s/hero-chromium-win32.png'] });
      expect(resolveShot({ projectName: 'chromium' }, shot({}), index)).toMatchObject({ status: 'resolved', target: 's/hero-chromium-win32.png' });
    });

    it('does not pick the identical baseline of another system', () => {
      const index = baselines({ [expectedHash]: ['s/hero-chromium-win32.png'], [actualHash]: ['s/hero-chromium-linux.png'] });
      expect(resolveShot({ projectName: 'chromium' }, shot({}), index, 'linux')).toMatchObject({ status: 'resolved', target: 's/hero-chromium-linux.png' });
    });

    it('leaves the screenshot unresolved when nothing tells the files apart', () => {
      const index = baselines({ [expectedHash]: ['b/hero-chromium.png'], [actualHash]: ['a/hero-chromium.png'] });
      expect(resolveShot({ projectName: 'chromium' }, shot({}), index)).toEqual({
        status: 'unresolved',
        kind: 'changed',
        reason: 'ambiguous',
        candidates: ['a/hero-chromium.png', 'b/hero-chromium.png'],
      });
    });

    it('still resolves its own baseline when another screenshot already looks like the new image', () => {
      const index = baselines({ [expectedHash]: ['s/hero-chromium.png'], [actualHash]: ['s/logo-chromium.png'] });
      expect(resolveShot({ projectName: 'chromium' }, shot({}), index)).toMatchObject({ status: 'resolved', target: 's/hero-chromium.png' });
    });
  });

  it('never uses the system to choose between different screenshots', () => {
    const files = ['s/logo-firefox-linux.png', 's/icon-webkit-win32.png'];
    expect(resolveShot({ projectName: 'chromium' }, shot({}), baselines({ [expectedHash]: files }), 'linux')).toMatchObject({ reason: 'ambiguous' });
  });

  it('finds a Git LFS pointer by the SHA-256 of the expected image', () => {
    const lfsOnly: Baselines = { root, index: new Map(), lfsIndex: new Map([[sha256('expected'), ['shots/hero.png']]]) };
    expect(resolveShot({ projectName: 'chromium' }, shot({ expected: { file: 'e.png', sha1: expectedHash, sha256: sha256('expected') } }), lfsOnly)).toEqual({
      status: 'resolved',
      kind: 'changed',
      target: 'shots/hero.png',
      via: 'lfs',
    });
  });

  it('lets Git LFS pointers and downloaded images compete with the usual tie-breaks', () => {
    // The same image is downloaded for firefox; the chromium baseline is only a pointer.
    const mixed: Baselines = {
      root,
      index: new Map([[expectedHash, ['a/firefox/hero.png']]]),
      lfsIndex: new Map([[sha256('expected'), ['a/chromium/hero.png']]]),
    };
    const withSha256 = shot({ expected: { file: 'e.png', sha1: expectedHash, sha256: sha256('expected') } });
    expect(resolveShot({ projectName: 'chromium' }, withSha256, mixed)).toMatchObject({ status: 'resolved', target: 'a/chromium/hero.png', via: 'lfs' });
    expect(resolveShot({ projectName: 'firefox' }, withSha256, mixed)).toMatchObject({ status: 'resolved', target: 'a/firefox/hero.png', via: 'tracked' });
  });

  it('lists every candidate when none of them fits the project and name', () => {
    const files = ['a/firefox/logo.png', 'b/webkit/logo.png'];
    expect(resolveShot({ projectName: 'chromium' }, shot({}), baselines({ [expectedHash]: files }))).toMatchObject({
      reason: 'ambiguous',
      candidates: files,
    });
  });

  it('falls back to untracked files only when no tracked file matches', () => {
    const untrackedOnly: Baselines = { root, index: new Map(), untrackedIndex: new Map([[expectedHash, ['shots/hero.png']]]) };
    expect(resolveShot({ projectName: 'chromium' }, shot({}), untrackedOnly)).toEqual({
      status: 'resolved',
      kind: 'changed',
      target: 'shots/hero.png',
      via: 'untracked',
    });
    const both: Baselines = {
      root,
      index: new Map([[expectedHash, ['shots/tracked.png']]]),
      untrackedIndex: new Map([[expectedHash, ['shots/untracked.png']]]),
    };
    expect(resolveShot({ projectName: 'chromium' }, shot({}), both)).toMatchObject({ target: 'shots/tracked.png', via: 'tracked' });
  });

  it('breaks ties among untracked files the same way', () => {
    const files = ['a/chromium/hero.png', 'b/chromium/hero.png'];
    const untracked: Baselines = { root, index: new Map(), untrackedIndex: new Map([[expectedHash, files]]) };
    expect(resolveShot({ projectName: 'chromium' }, shot({}), untracked)).toMatchObject({ status: 'unresolved', reason: 'ambiguous' });
  });

  it('reports when nothing matches', () => {
    expect(resolveShot({ projectName: 'chromium' }, shot({}), baselines({}))).toMatchObject({ status: 'unresolved', reason: 'no-match' });
  });

  it('reports a changed screenshot without expected image', () => {
    expect(resolveShot({ projectName: 'chromium' }, shot({ expected: null }), baselines({}))).toMatchObject({
      status: 'unresolved',
      kind: 'changed',
      reason: 'no-expected-image',
    });
  });

  it('reports a screenshot whose actual image is missing', () => {
    const missing = shot({ actual: { file: 'actual.png', sha1: null } });
    expect(resolveShot({ projectName: 'chromium' }, missing, baselines({}))).toMatchObject({ reason: 'missing-image' });
  });

  it('uses the reported path for new screenshots, even when the image matches a baseline', () => {
    const fresh = shot({ missingPath: '/home/runner/work/app/app/e2e/new.png', expected: { file: 'e.png', sha1: expectedHash } });
    expect(resolveShot({ projectName: 'chromium' }, fresh, baselines({ [expectedHash]: ['e2e/other.png'] }))).toEqual({
      status: 'resolved',
      kind: 'new',
      target: 'e2e/new.png',
      via: 'path',
    });
  });

  it('reports new screenshots whose path is outside the repository', () => {
    const fresh = shot({ missingPath: '/home/alice/other-project/new.png' });
    expect(resolveShot({ projectName: 'chromium' }, fresh, baselines({}))).toMatchObject({ kind: 'new', reason: 'outside-repo' });
  });

  describe('new screenshots from a workflow that checks out into a subfolder', () => {
    // actions/checkout with path: web puts the repository at <workspace>/web.
    const runner = '/home/runner/work/app/app/web';
    const newShot = (dir: string, file: string) => {
      const missingPath = `${dir}/tests/a.spec.ts-snapshots/${file}`;
      return {
        failure: { projectName: 'chromium', file: 'a.spec.ts', error: `Error: A snapshot doesn't exist at ${missingPath}.\n\n    at ${dir}/tests/a.spec.ts:12:5` },
        shot: shot({ missingPath }),
      };
    };
    const repoWith = (files: string[]): Baselines => {
      const repo = tempDir();
      writeFiles(repo, Object.fromEntries(files.map((f) => [f, ''])));
      return { root: repo, index: new Map() };
    };

    it('leaves out the checkout folder, found from where the test file is', () => {
      const { failure, shot: fresh } = newShot(runner, 'fresh-linux.png');
      expect(resolveShot(failure, fresh, repoWith(['tests/a.spec.ts']))).toMatchObject({ kind: 'new', target: 'tests/a.spec.ts-snapshots/fresh-linux.png' });
    });

    it('does the same with Windows runner paths', () => {
      const { failure, shot: fresh } = newShot('D:\\a\\app\\app\\web', 'fresh-win32.png');
      const windows = { ...failure, error: failure.error.replaceAll('/', '\\') };
      const target = resolveShot(windows, { ...fresh, missingPath: (fresh.missingPath ?? '').replaceAll('/', '\\') }, repoWith(['tests/a.spec.ts']));
      expect(target).toMatchObject({ target: 'tests/a.spec.ts-snapshots/fresh-win32.png' });
    });

    it('keeps a folder of that name when the test file is in it', () => {
      const { failure, shot: fresh } = newShot(runner, 'fresh-linux.png');
      expect(resolveShot(failure, fresh, repoWith(['web/tests/a.spec.ts']))).toMatchObject({ target: 'web/tests/a.spec.ts-snapshots/fresh-linux.png' });
    });

    it('keeps the reported path when the test file is not found', () => {
      const { failure, shot: fresh } = newShot(runner, 'fresh-linux.png');
      expect(resolveShot(failure, fresh, repoWith(['other.spec.ts']))).toMatchObject({ target: 'web/tests/a.spec.ts-snapshots/fresh-linux.png' });
      expect(resolveShot({ projectName: 'chromium' }, fresh, repoWith(['tests/a.spec.ts']))).toMatchObject({ target: 'web/tests/a.spec.ts-snapshots/fresh-linux.png' });
    });
  });
});

describe('helpers', () => {
  it('writes project names like Playwright does', () => {
    expect(projectPathName('Mobile Chrome')).toBe('Mobile-Chrome');
    expect(projectPathName('chromium')).toBe('chromium');
    expect(projectPathName('setup/db')).toBe('setup-db');
    expect(projectPathName('v1.2 chrome')).toBe('v1.2-chrome');
  });

  it('narrows candidates by the last segment of the screenshot name', () => {
    expect(narrowCandidates(['x/chromium/nav/menu.png', 'x/chromium/menu-old.png'], 'chromium', 'nav/menu')).toEqual([
      'x/chromium/nav/menu.png',
      'x/chromium/menu-old.png',
    ]);
  });

  it('hashes files and skips the ones that are missing', async () => {
    const root = tempDir();
    writeFiles(root, { 'a.png': png('same'), 'b/c.png': png('same'), 'd.png': png('other') });
    const index = await hashFiles(root, ['a.png', 'b/c.png', 'd.png', 'gone.png']);
    expect(index.get(sha1(png('same')))).toEqual(['a.png', 'b/c.png']);
    expect(index.get(sha1(png('other')))).toEqual(['d.png']);
    expect([...index.values()].flat()).not.toContain('gone.png');
  });
});
