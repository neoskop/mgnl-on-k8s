import { readdir, rm, mkdir, copyFile, stat, readFile, access } from 'node:fs/promises';
import { join, relative, dirname, sep } from 'node:path';
import { logger, bold } from './logger.js';

const EXCLUDE_DIRS = new Set(['.git', 'mtk']);

async function pathExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function getAllFiles(dir, baseDir = dir) {
  const files = [];

  if (!(await pathExists(dir))) {
    return files;
  }

  const entries = await readdir(dir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    const relativePath = relative(baseDir, fullPath);

    if (entry.isDirectory()) {
      if (!EXCLUDE_DIRS.has(entry.name)) {
        const subFiles = await getAllFiles(fullPath, baseDir);
        files.push(...subFiles);
      }
    } else {
      files.push(relativePath);
    }
  }

  return files;
}

/**
 * Collect the files of all sources, keyed by their path below the target.
 *
 * A light module is a top-level entry of a source directory, and only one
 * source may ship it. The first source that ships a module owns it, so the main
 * source wins: the same module in a later source is skipped, and every sync
 * reports the clash until one of the repositories renames it.
 */
async function collectSourceFiles(sources) {
  const files = new Map();
  const owners = new Map();

  for (const { name, dir } of sources) {
    const sourceFiles = await getAllFiles(dir);
    const clashes = new Set();

    for (const file of sourceFiles) {
      const module = file.split(sep)[0];
      const owner = owners.get(module) ?? name;

      if (owner !== name) {
        clashes.add(`${module} (owned by ${owner})`);
        continue;
      }

      owners.set(module, name);
      files.set(file, join(dir, file));
    }

    for (const clash of clashes) {
      logger.error(`Skipping light module ${bold(clash)} from source ${bold(name)}: another source already ships it`);
    }
  }

  return files;
}

async function removeDeletedFiles(sourceFiles, targetDir) {
  if (!(await pathExists(targetDir))) {
    return 0;
  }

  const targetFiles = await getAllFiles(targetDir);
  let removed = 0;

  for (const file of targetFiles) {
    if (!sourceFiles.has(file)) {
      await rm(join(targetDir, file), { force: true });
      removed++;
    }
  }

  return removed;
}

/**
 * Whether the target copy already has the exact content of the source file.
 *
 * Deliberately ignores mtime: a `git clone` from scratch produces a fresh
 * checkout with all-new mtimes, so an mtime comparison would report every
 * single file as changed. Size is the cheap pre-filter, content the verdict.
 *
 * Equal-sized files are read whole — bounded by the largest light module asset
 * (tens of MB), one pair at a time. Switch to streamed chunk comparison if
 * light modules ever carry files that do not fit the container's memory limit.
 */
async function isUpToDate(sourcePath, targetPath) {
  let sourceStat;
  let targetStat;

  try {
    [sourceStat, targetStat] = await Promise.all([stat(sourcePath), stat(targetPath)]);
  } catch {
    return false;
  }

  if (sourceStat.size !== targetStat.size) {
    return false;
  }

  const [sourceContent, targetContent] = await Promise.all([
    readFile(sourcePath),
    readFile(targetPath),
  ]);

  return sourceContent.equals(targetContent);
}

async function copyChangedFiles(sourceFiles, targetDir) {
  let copied = 0;

  for (const [file, sourcePath] of sourceFiles) {
    const targetPath = join(targetDir, file);

    if (await isUpToDate(sourcePath, targetPath)) {
      continue;
    }

    await mkdir(dirname(targetPath), { recursive: true });
    await copyFile(sourcePath, targetPath);
    copied++;
  }

  return copied;
}

/**
 * Mirror the light modules from the checkout into the directory Magnolia watches.
 *
 * Only files whose content actually differs are written. Magnolia watches the
 * target through inotify and Java caps a WatchKey at 512 pending events per
 * directory (`jdk.nio.file.WatchService.maxEventsPerPoll`); past that the JVM
 * replaces the events with a single OVERFLOW, which Magnolia logs but does not
 * act on, so the changed definition is silently never reloaded. Rewriting the
 * whole tree on every sync blew through that cap and lost the one change that
 * mattered.
 *
 * `sources` lists `{ name, dir }` in priority order, main source first. All of
 * them share the target, so a file is deleted only when no source has it
 * anymore; syncing them one by one would delete each other's modules.
 */
export async function syncModules(sources, targetDir) {
  logger.info(`Syncing ${sources.map(({ dir }) => bold(dir)).join(', ')} to ${bold(targetDir)}`);

  const sourceFiles = await collectSourceFiles(sources);
  const removed = await removeDeletedFiles(sourceFiles, targetDir);
  const copied = await copyChangedFiles(sourceFiles, targetDir);

  logger.info(
    `Synced ${bold(`${copied} changed`)} and ${bold(`${removed} deleted`)} of ${bold(sourceFiles.size)} files`
  );
}
