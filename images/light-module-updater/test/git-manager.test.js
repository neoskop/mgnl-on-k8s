import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitManager } from '../src/git-manager.js';

function git(cwd, ...args) {
  execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    stdio: 'ignore',
  });
}

/** A bare repository with one light module on master, plus an empty checkout directory. */
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'lmu-git-'));
  const seed = join(root, 'seed');
  const repoDir = join(root, 'repo');

  await mkdir(join(seed, 'light-modules', 'site', 'templates'), { recursive: true });
  await mkdir(repoDir);
  await writeFile(join(seed, 'light-modules', 'site', 'templates', 'home.yaml'), 'title: home\n');
  git(seed, 'init', '-q', '-b', 'master');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-q', '-m', 'init');
  git(root, 'clone', '-q', '--bare', seed, 'remote.git');

  return { root, repoDir, repoUrl: `file://${join(root, 'remote.git')}` };
}

const source = (repoUrl, repoDir, branch) => ({
  name: 'campaign',
  repoUrl,
  sourceDir: 'light-modules',
  branch,
  repoDir,
  sshKeyPath: null,
});

test('a clone whose checkout failed is not usable', async (t) => {
  const { root, repoDir, repoUrl } = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const manager = new GitManager(source(repoUrl, repoDir, 'missing'));

  await assert.rejects(() => manager.clone());

  // git clone itself succeeded and left a valid HEAD
  assert.ok(existsSync(join(repoDir, '.git', 'HEAD')));
  assert.equal(manager.isCloned(), false);
  assert.equal(await manager.isHealthy(), false);
});

test('a clone that checked out the branch is usable', async (t) => {
  const { root, repoDir, repoUrl } = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const manager = new GitManager(source(repoUrl, repoDir, 'master'));

  await manager.clone();

  assert.ok(existsSync(join(repoDir, 'light-modules', 'site', 'templates', 'home.yaml')));
  assert.equal(manager.isCloned(), true);
  assert.equal(await manager.isHealthy(), true);
});
