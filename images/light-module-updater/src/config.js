import { join } from 'node:path';
import { logger, bold } from './logger.js';

// Same rule as the chart, which also uses the name for volumes and Secrets.
const SOURCE_NAME = /^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$/;

/**
 * Further repositories whose light modules land next to the main ones, as a
 * JSON array in EXTRA_SOURCES: `[{ "name", "repoUrl", "sourceDir", "branch",
 * "sshKeyPath" }]`. They always follow a branch; only the main source reads the
 * tag file. Without `sshKeyPath`, git uses the main source's key.
 */
function parseExtraSources(raw, extraRepoBaseDir) {
  if (!raw) {
    return [];
  }

  let entries;
  try {
    entries = JSON.parse(raw);
  } catch (error) {
    throw new Error(`${bold('EXTRA_SOURCES')} is not valid JSON: ${error.message}`);
  }

  if (!Array.isArray(entries)) {
    throw new Error(`${bold('EXTRA_SOURCES')} must be a JSON array`);
  }

  const names = new Set();

  return entries.map((entry, index) => {
    const { name, repoUrl, sourceDir, branch, sshKeyPath } = entry ?? {};

    if (typeof name !== 'string' || !SOURCE_NAME.test(name)) {
      throw new Error(`${bold(`EXTRA_SOURCES[${index}].name`)} must be up to 32 lowercase letters, digits and dashes`);
    }
    if (name === 'main') {
      throw new Error(`${bold('EXTRA_SOURCES')} can't use the name ${bold('main')}, it is the main source`);
    }
    if (names.has(name)) {
      throw new Error(`${bold('EXTRA_SOURCES')} lists the source ${bold(name)} twice`);
    }
    if (!repoUrl || !sourceDir) {
      throw new Error(`${bold('EXTRA_SOURCES')} entry ${bold(name)} needs a repoUrl and a sourceDir`);
    }
    names.add(name);

    return {
      name,
      repoUrl,
      sourceDir,
      branch: branch || 'master',
      repoDir: join(extraRepoBaseDir, name),
      sshKeyPath: sshKeyPath || null,
    };
  });
}

export function loadConfig() {
  const config = {
    gitRepoUrl: process.env.GIT_REPO_URL || '',
    sourceDir: process.env.SOURCE_DIR || '',
    gitBranch: process.env.GIT_BRANCH || 'master',
    checkoutTag: process.env.CHECKOUT_TAG === 'true',
    pollInterval: parseInt(process.env.POLL_INTERVAL, 10) || 30,
    repoDir: process.env.REPO_DIR || '/home/node/repo',
    targetDir: process.env.TARGET_DIR || '/home/tomcat/light-modules',
    tagFilePath: '/home/docker/config/tag',
  };

  const missing = [];
  if (!config.gitRepoUrl) missing.push('GIT_REPO_URL');
  if (!config.sourceDir) missing.push('SOURCE_DIR');

  if (missing.length > 0) {
    logger.error(`Missing required environment variables: ${missing.map(bold).join(', ')}`);
    return null;
  }

  let extraSources;
  try {
    extraSources = parseExtraSources(
      process.env.EXTRA_SOURCES,
      process.env.EXTRA_REPO_BASE_DIR || '/home/node/repos'
    );
  } catch (error) {
    logger.error(error.message);
    return null;
  }

  // Priority order: the main source wins a module name clash.
  config.sources = [
    {
      name: 'main',
      repoUrl: config.gitRepoUrl,
      sourceDir: config.sourceDir,
      branch: config.gitBranch,
      repoDir: config.repoDir,
      sshKeyPath: null,
    },
    ...extraSources,
  ];

  return Object.freeze(config);
}
