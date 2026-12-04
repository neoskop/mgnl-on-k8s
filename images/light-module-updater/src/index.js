import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from './config.js';
import { logger, bold } from './logger.js';
import { GitManager } from './git-manager.js';
import { syncModules } from './sync-manager.js';
import { sleep, retryForever, withRetry } from './retry.js';
import { startHealthServer, setHealthy, setReady } from './health-server.js';

let currentTag = null;
// A source changed but the target hasn't caught up yet, e.g. because another
// source had no usable checkout or the sync failed. Kept across poll cycles.
let syncPending = false;

async function readTagFromFile(tagFilePath) {
  try {
    if (existsSync(tagFilePath)) {
      const tag = (await readFile(tagFilePath, 'utf8')).trim();
      return tag || null;
    }
  } catch {
    // Ignore read errors
  }
  return null;
}

function sourceDirs(gits) {
  return gits.map((git) => ({ name: git.name, dir: join(git.source.repoDir, git.source.sourceDir) }));
}

/**
 * Mirror all sources into the target. Skipped while any source lacks a usable
 * checkout: its files would be missing from the union, and the sync would
 * delete its modules.
 */
async function syncAll(gits, config) {
  const unusable = [];
  for (const git of gits) {
    if (!(await git.isHealthy())) {
      unusable.push(git.name);
    }
  }

  if (unusable.length > 0) {
    logger.warn(
      `Skipping sync: ${unusable.map(bold).join(', ')} has no usable checkout, its modules stay as they are`
    );
    return false;
  }

  await syncModules(sourceDirs(gits), config.targetDir);
  return true;
}

/** Returns whether the checkout of the main source moved to a new tag. */
async function updateTag(git, config) {
  const newTag = await readTagFromFile(config.tagFilePath);

  if (!newTag || newTag === currentTag) {
    return false;
  }

  if (currentTag === null) {
    logger.info(`Tag was set to ${bold(newTag)}. Fetching and checking out tag`);
  } else {
    logger.info(`Tag was changed from ${bold(currentTag)} to ${bold(newTag)}. Fetching and checking out tag`);
  }

  const result = await withRetry(
    async () => {
      await git.checkoutTag(newTag);
    },
    { operationName: 'tag checkout' }
  );

  if (!result.success) {
    return false;
  }

  currentTag = newTag;
  return true;
}

/** Returns whether the checkout of the source changed. */
async function updateBranch(git) {
  // A failed clone leaves no usable checkout, and comparing its HEAD with the
  // remote would never notice: clone again until it succeeds.
  if (!(await git.isHealthy())) {
    logger.warn(`${bold(git.name)} has no usable checkout ... will try to clone from scratch`);
    return cloneFromScratch(git);
  }

  const fetchResult = await withRetry(
    async () => {
      await git.fetch();
    },
    { operationName: `fetch ${git.name}` }
  );

  if (!fetchResult.success) {
    logger.warn(`${bold(`git fetch`)} of ${bold(git.name)} failed, keeping the existing checkout and retrying next cycle`);
    return false;
  }

  try {
    if (!(await git.hasRemoteChanges())) {
      return false;
    }

    const pullResult = await withRetry(
      async () => {
        await git.pull();
      },
      { operationName: `pull ${git.name}` }
    );

    if (pullResult.success) {
      return true;
    }

    logger.warn(`${bold(`git pull origin ${git.source.branch}`)} of ${bold(git.name)} failed ... will try to clone from scratch`);
    return cloneFromScratch(git);
  } catch (error) {
    logger.warn(`Error checking ${git.name} for changes: ${error.message}`);
    return false;
  }
}

async function cloneFromScratch(git) {
  try {
    await git.cloneFromScratch();
    return true;
  } catch (error) {
    logger.error(`Clone of ${git.name} from scratch failed: ${error.message}`);
    return false;
  }
}

async function pollCycle(gits, config) {
  const [main, ...extras] = gits;

  if (config.checkoutTag ? await updateTag(main, config) : await updateBranch(main)) {
    syncPending = true;
  }

  for (const git of extras) {
    if (await updateBranch(git)) {
      syncPending = true;
    }
  }

  if (syncPending && (await syncAll(gits, config))) {
    syncPending = false;
  }
}

async function pollLoop(gits, config) {
  if (config.checkoutTag) {
    logger.info(`Starting to check tag config file (${bold(config.tagFilePath)}) for changes...`);
  } else {
    logger.info('Starting to check repository for changes...');
  }
  if (gits.length > 1) {
    logger.info(`Also following ${gits.slice(1).map((git) => bold(`${git.name} (${git.source.branch})`)).join(', ')}`);
  }

  let consecutiveFailures = 0;

  while (true) {
    try {
      await pollCycle(gits, config);
      consecutiveFailures = 0;
      setHealthy(true);
    } catch (error) {
      logger.error(`Poll cycle error: ${error.message}`);
      consecutiveFailures++;
      if (consecutiveFailures >= 3) {
        setHealthy(false);
      }
      // Continue to next iteration - never exit
    }

    await sleep(config.pollInterval * 1000);
  }
}

async function main() {
  logger.info('Light Module Updater starting...');

  // Start health server
  await startHealthServer();

  // Load configuration - retry forever if missing
  let config = null;
  while (config === null) {
    config = loadConfig();
    if (config === null) {
      logger.warn('Waiting for configuration...');
      await sleep(10000);
    }
  }

  // One Git manager per source, main source first
  const gits = config.sources.map((source) => new GitManager(source));
  for (const git of gits) {
    await git.initialize();
  }

  // Initial clone if not already cloned. Every source has to be there before
  // the first sync and readiness: a missing one would lose its modules.
  for (const git of gits) {
    if (!git.isCloned()) {
      await retryForever(
        async () => {
          await git.clone();
        },
        { operationName: `initial clone of ${git.name}` }
      );
    }
  }

  // Initial sync
  logger.info('Copying modules initially');
  await retryForever(
    async () => {
      await syncModules(sourceDirs(gits), config.targetDir);
    },
    { operationName: 'initial sync' }
  );

  // Mark as ready and healthy after initial sync
  setReady(true);
  setHealthy(true);

  // Check for initial tag if in tag mode
  if (config.checkoutTag) {
    const tag = await readTagFromFile(config.tagFilePath);
    if (tag) {
      currentTag = tag;
      await gits[0].checkoutTag(tag);
      await syncAll(gits, config);
    } else {
      logger.warn(`${bold('CHECKOUT_TAG')} is true, yet no tag is specified`);
    }
  }

  // Start polling loop - runs forever
  await pollLoop(gits, config);
}

// Entry point - NEVER exits
async function run() {
  while (true) {
    try {
      await main();
    } catch (error) {
      logger.error(`Fatal error: ${error.message}`);
      logger.info('Restarting in 10 seconds...');
      await sleep(10000);
    }
  }
}

// Graceful shutdown when tini forwards signals from Kubernetes
const shutdown = (signal) => {
  logger.info(`Received ${signal}, shutting down`);
  process.exit(0);
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

run();
