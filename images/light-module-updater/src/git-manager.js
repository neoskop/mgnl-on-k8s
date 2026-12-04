import { simpleGit } from 'simple-git';
import { existsSync } from 'node:fs';
import { rm, mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { logger, bold } from './logger.js';

// Written into .git once a clone is checked out. `git clone --no-checkout`
// already leaves a valid HEAD, so without it a clone whose checkout failed
// (unknown branch, network error while fetching the blobs) would pass for a
// usable one, and a sync would delete the modules of that source.
const CHECKOUT_MARKER = 'light-module-updater-checked-out';

export class GitManager {
  constructor(source) {
    this.source = source;
    this.name = source.name;
    this.git = null;
  }

  createClient() {
    const { repoDir, sshKeyPath } = this.source;

    if (!sshKeyPath) {
      return simpleGit({ baseDir: repoDir, binary: 'git', maxConcurrentProcesses: 1 });
    }

    // A GitHub deploy key works for one repository only, so an extra source can
    // bring its own. simple-git refuses GIT_SSH_COMMAND unless both of its
    // guards allow it, and rejects a custom environment that carries editor or
    // pager variables, so pass only what git over SSH needs.
    return simpleGit({
      baseDir: repoDir,
      binary: 'git',
      maxConcurrentProcesses: 1,
      allowEnvironment: ['GIT_SSH_COMMAND'],
      unsafe: { allowUnsafeSshCommand: true },
    }).env({
      HOME: process.env.HOME,
      PATH: process.env.PATH,
      GIT_SSH_COMMAND: `ssh -i ${sshKeyPath} -o IdentitiesOnly=yes`,
    });
  }

  async initialize() {
    await mkdir(this.source.repoDir, { recursive: true });
    this.git = this.createClient();

    await this.configureGitMemory();

    // Configure git settings
    await this.git.addConfig('pull.ff', 'only', false, 'global');
    await this.git.addConfig('advice.detachedHead', 'false', false, 'global');
  }

  async configureGitMemory() {
    let memoryLimitMb = 250; // Default fallback

    try {
      const { readFile } = await import('node:fs/promises');

      // Try cgroup v2 first, then v1
      const memFiles = ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes'];

      for (const memFile of memFiles) {
        try {
          const content = await readFile(memFile, 'utf8');
          const bytes = parseInt(content.trim(), 10);
          if (!isNaN(bytes) && bytes > 0 && bytes < Number.MAX_SAFE_INTEGER) {
            memoryLimitMb = Math.floor(bytes / 1024 / 1024);
            break;
          }
        } catch {
          // Try next file
        }
      }
    } catch {
      // Use default
    }

    logger.info(`Configuring Git for memory limit of ${bold(`${memoryLimitMb} MiB`)}`);

    await this.git.addConfig('core.packedGitWindowSize', `${Math.floor(memoryLimitMb / 10)}m`, false, 'global');
    await this.git.addConfig('core.packedGitLimit', `${Math.floor(memoryLimitMb / 2)}m`, false, 'global');
    await this.git.addConfig('pack.deltaCacheSize', `${Math.floor(memoryLimitMb / 4)}m`, false, 'global');
    await this.git.addConfig('pack.packSizeLimit', `${Math.floor(memoryLimitMb / 4)}m`, false, 'global');
    await this.git.addConfig('pack.windowMemory', `${Math.floor(memoryLimitMb / 4)}m`, false, 'global');
    await this.git.addConfig('pack.threads', '1', false, 'global');
  }

  async clone() {
    const { name, repoUrl, repoDir, sourceDir, branch } = this.source;

    logger.info(`Cloning ${bold(repoUrl)} (${name}) to ${bold(repoDir)}`);

    // Clean contents of repo directory (don't remove dir itself — it may be a mount point)
    const entries = await readdir(repoDir);
    await Promise.all(entries.map((e) => rm(join(repoDir, e), { recursive: true, force: true })));

    // Initialize git in the directory
    this.git = this.createClient();

    // Sparse clone
    await this.git.clone(repoUrl, repoDir, [
      '--filter=blob:none',
      '--no-checkout',
      '--sparse',
    ]);

    // Re-initialize git after clone
    this.git = this.createClient();

    // Set sparse checkout path
    await this.git.raw(['sparse-checkout', 'add', sourceDir]);

    // Checkout branch
    await this.git.checkout(branch);
    await writeFile(this.checkoutMarkerPath(), '');

    logger.info(`Repository ${name} cloned and checked out to branch ${bold(branch)}`);
  }

  async fetch() {
    await this.git.fetch('origin');
  }

  async hasRemoteChanges() {
    const localRef = await this.git.revparse(['HEAD']);
    const remoteRef = await this.git.revparse([`origin/${this.source.branch}`]);
    return localRef.trim() !== remoteRef.trim();
  }

  async pull() {
    logger.info(`Pulling changes of ${this.name}`);
    await this.git.pull('origin', this.source.branch);
  }

  async checkoutTag(tag) {
    logger.info(`Checking out tag ${bold(tag)}`);
    await this.fetch();
    await this.git.checkout(`tags/${tag}`);
  }

  checkoutMarkerPath() {
    return join(this.source.repoDir, '.git', CHECKOUT_MARKER);
  }

  /** Whether a clone got as far as checking out the branch. */
  isCloned() {
    return existsSync(this.checkoutMarkerPath());
  }

  /**
   * Whether the local checkout is usable, i.e. worth keeping around when a
   * network operation fails. A transient `git fetch` failure says nothing about
   * the checkout, so it must not trigger a wipe-and-clone.
   */
  async isHealthy() {
    if (!this.isCloned()) {
      return false;
    }

    try {
      await this.git.revparse(['HEAD']);
      return true;
    } catch {
      return false;
    }
  }

  async cloneFromScratch() {
    await this.clone();
  }
}
