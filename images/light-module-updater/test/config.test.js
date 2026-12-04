import assert from 'node:assert/strict';
import test from 'node:test';
import { loadConfig } from '../src/config.js';

function withEnv(env, fn) {
  const saved = { ...process.env };
  Object.assign(process.env, { GIT_REPO_URL: 'git@github.com:example/main.git', SOURCE_DIR: 'light-modules' }, env);
  try {
    return fn();
  } finally {
    process.env = saved;
  }
}

test('without extra sources only the main source is followed', () => {
  const config = withEnv({ EXTRA_SOURCES: '' }, loadConfig);

  assert.deepEqual(
    config.sources.map(({ name, repoUrl }) => ({ name, repoUrl })),
    [{ name: 'main', repoUrl: 'git@github.com:example/main.git' }]
  );
});

test('extra sources follow the main source with their own checkout', () => {
  const config = withEnv(
    {
      EXTRA_REPO_BASE_DIR: '/repos',
      EXTRA_SOURCES: JSON.stringify([
        { name: 'campaign', repoUrl: 'git@github.com:example/campaign.git', sourceDir: 'light-modules' },
      ]),
    },
    loadConfig
  );

  assert.deepEqual(config.sources[1], {
    name: 'campaign',
    repoUrl: 'git@github.com:example/campaign.git',
    sourceDir: 'light-modules',
    branch: 'master',
    repoDir: '/repos/campaign',
    sshKeyPath: null,
  });
});

test('rejects extra sources it cannot follow safely', () => {
  const source = { repoUrl: 'git@github.com:example/campaign.git', sourceDir: 'light-modules' };
  const invalid = [
    'not json',
    JSON.stringify({ name: 'campaign', ...source }),
    JSON.stringify([{ name: 'Campaign', ...source }]),
    JSON.stringify([{ name: 'a'.repeat(33), ...source }]),
    JSON.stringify([{ name: 'main', ...source }]),
    JSON.stringify([{ name: 'campaign', ...source }, { name: 'campaign', ...source }]),
    JSON.stringify([{ name: 'campaign', repoUrl: source.repoUrl }]),
  ];

  for (const raw of invalid) {
    assert.equal(withEnv({ EXTRA_SOURCES: raw }, loadConfig), null, raw);
  }
});
