import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Manifest } from 'release-please';

const root = new URL('../../', import.meta.url);
const config = JSON.parse(readFileSync(new URL('.release-please-config.json', root)));
// Fixed released versions keep simulations independent of the live manifest.
const versions = { '.': '0.5.0', 'things/testurl': '1.2.0',
  'helpers/counter': '0.2.0', 'fakes/fakectx': '1.0.0' };
const boundary = 'a'.repeat(40);
const quiet = Object.fromEntries(['info', 'warn', 'debug', 'error', 'trace'].map(k => [k, () => {}]));
const commit = (message, files) => ({ sha: 'b'.repeat(40), message, files });

async function proposal(commits) {
  const client = new Proxy({
    repository: { owner: 'madflojo', repo: 'testlazy', defaultBranch: 'main' },
    async getFileJson(path) {
      if (path === '.release-please-config.json') return config;
      if (path === '.release-please-manifest.json') return versions;
      throw new Error(`Unexpected fixture JSON: ${path}`);
    },
    async getFileContents(path) {
      const content = readFileSync(new URL(path, root), 'utf8');
      return { content: Buffer.from(content).toString('base64'), parsedContent: content, sha: boundary };
    },
    async *releaseIterator() {
      for (const [path, version] of Object.entries(versions)) {
        const tagName = path === '.' ? `v${version}` : `${path}/v${version}`;
        yield { tagName, name: tagName, sha: boundary, notes: '' };
      }
    },
    async *tagIterator() {},
    async *mergeCommitIterator() {
      yield* commits;
      yield { sha: boundary, message: 'chore: release baseline', files: ['.release-please-manifest.json'] };
    },
  }, { get(target, key) {
    if (!(key in target)) throw new Error(`Unexpected SCM API: ${String(key)}`);
    return target[key];
  } });
  const manifest = await Manifest.fromManifest(client, 'main', '.release-please-config.json',
    '.release-please-manifest.json', { logger: quiet });
  return manifest.buildPullRequests();
}

async function expectRelease(files, changedVersions, changelogs, tags) {
  const prs = await proposal([commit('fix: correct module behavior', files)]);
  assert.equal(prs.length, 1);
  const updates = prs[0].updates;
  for (const update of updates) {
    if (!update.createIfMissing) {
      assert.doesNotThrow(() => readFileSync(new URL(update.path, root)),
        `Release update points to a missing file: ${update.path}`);
    }
  }
  const manifest = updates.find(u => u.path === '.release-please-manifest.json');
  assert.deepEqual(JSON.parse(manifest.updater.updateContent(JSON.stringify(versions))),
    { ...versions, ...changedVersions });
  assert.deepEqual(updates.filter(u => u.path.endsWith('CHANGELOG.md')).map(u => u.path).sort(),
    changelogs.sort());
  for (const tag of tags) assert(prs[0].body.toString().includes(tag), `Missing release tag ${tag}`);
  return prs;
}

test('counter-only fix releases counter without bumping root', async () => {
  await expectRelease(['helpers/counter/counter.go', 'helpers/counter/counter_test.go'],
    { 'helpers/counter': '0.2.1' }, ['helpers/counter/CHANGELOG.md'], ['helpers/counter/v0.2.1']);
});

test('testurl-only fix does not bump root', async () => {
  await expectRelease(['things/testurl/url.go'], { 'things/testurl': '1.2.1' },
    ['things/testurl/CHANGELOG.md'], ['things/testurl/v1.2.1']);
});

test('fakectx-only fix does not bump root', async () => {
  await expectRelease(['fakes/fakectx/context.go'], { 'fakes/fakectx': '1.0.1' },
    ['fakes/fakectx/CHANGELOG.md'], ['fakes/fakectx/v1.0.1']);
});

test('root-only fix still releases root', async () => {
  await expectRelease(['testlazy.go'], { '.': '0.5.1' }, ['CHANGELOG.md'], ['v0.5.1']);
});

test('mixed root and counter fix releases both with independent versions', async () => {
  await expectRelease(['testlazy.go', 'helpers/counter/counter.go'],
    { '.': '0.5.1', 'helpers/counter': '0.2.1' },
    ['CHANGELOG.md', 'helpers/counter/CHANGELOG.md'], ['v0.5.1', 'helpers/counter/v0.2.1']);
});

test('a sibling path sharing the counter prefix is not excluded from root', async () => {
  await expectRelease(['helpers/counterfeit/example.go'], { '.': '0.5.1' },
    ['CHANGELOG.md'], ['v0.5.1']);
});

test('CI-only maintenance creates no release', async () => {
  assert.deepEqual(await proposal([commit('ci: maintain validation', ['.github/workflows/tests.yml'])]), []);
});


test('config-only CI maintenance does not release the root library', async () => {
  assert.deepEqual(await proposal([commit('ci: standardize repository maintenance',
    ['.release-please-config.json', '.github/workflows/release-please.yml'])]), []);
});

test('root documentation remains releasable under the existing notes policy', async () => {
  const prs = await proposal([commit('docs: clarify root API', ['README.md'])]);
  assert.equal(prs.length, 1);
  const update = prs[0].updates.find(u => u.path === '.release-please-manifest.json');
  assert.deepEqual(JSON.parse(update.updater.updateContent(JSON.stringify(versions))),
    { ...versions, '.': '0.5.1' });
});

test('nested module CI notes retain their existing release behavior', async () => {
  const prs = await proposal([commit('ci: maintain counter tests', ['helpers/counter/Makefile'])]);
  assert.equal(prs.length, 1);
  const update = prs[0].updates.find(u => u.path === '.release-please-manifest.json');
  assert.deepEqual(JSON.parse(update.updater.updateContent(JSON.stringify(versions))),
    { ...versions, 'helpers/counter': '0.2.1' });
});

test('root note visibility differs only for CI maintenance', () => {
  assert.deepEqual(config.packages['.']['changelog-sections'],
    config['changelog-sections'].map(section => section.type === 'ci'
      ? { ...section, hidden: true } : section));
});

test('recorded history since v0.5.0 proposes only the counter patch', async () => {
  const history = JSON.parse(readFileSync(new URL('history.json', import.meta.url)));
  const repair = commit('ci(release): isolate nested module release candidates', [
    '.release-please-config.json', 'CONTRIBUTING.md', '.github/workflows/tests.yml',
    '.github/dependabot.yml', 'tools/release-validation/package.json',
    'tools/release-validation/package-lock.json', 'tools/release-validation/.gitignore',
    'tools/release-validation/release.test.mjs', 'tools/release-validation/history.json',
  ]);
  const prs = await proposal([repair, ...history.commits]);
  assert.equal(prs.length, 1);
  const update = prs[0].updates.find(u => u.path === '.release-please-manifest.json');
  assert.deepEqual(JSON.parse(update.updater.updateContent(JSON.stringify(versions))),
    { ...versions, 'helpers/counter': '0.2.1' });
  assert.deepEqual(prs[0].updates.map(u => u.path).sort(),
    ['.release-please-manifest.json', 'helpers/counter/CHANGELOG.md', 'helpers/counter/go.mod'].sort());
  const body = prs[0].body.toString();
  assert(body.includes('helpers/counter/v0.2.1'));
  assert(!body.includes('v0.5.1'));
  assert.equal(body.split('honor pre-satisfied waits').length - 1, 1);
});
