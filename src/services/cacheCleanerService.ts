import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CacheSummaryInfo } from '../shared/types';

const CONVERSATION_EXTENSIONS = ['.pb', '.db', '.db-wal', '.db-shm'];
const CONVERSATION_FILE_PATTERN = /^(.+)(\.pb|\.db|\.db-wal|\.db-shm)$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface BrainTaskEntry {
  id: string;
  size: number;
  activityMs: number;
}

export interface CleanPlanFile {
  path: string;
  size: number;
}

export interface CleanPlan {
  keepCount: number;
  tasks: Array<{ id: string; size: number; conversations: CleanPlanFile[] }>;
  orphanConversations: CleanPlanFile[];
  totalBytes: number;
}

export interface CleanResult {
  deletedTasks: number;
  deletedFiles: number;
  freedBytes: number;
  failedCount: number;
}

export function isValidUuidId(id: string): boolean {
  return UUID_PATTERN.test(id);
}

export function isPathWithinDirectory(
  candidatePath: string,
  baseDir: string,
  caseInsensitive = process.platform === 'win32',
): boolean {
  const resolvedBase = path.resolve(baseDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const normBase = caseInsensitive ? resolvedBase.toLowerCase() : resolvedBase;
  const normCandidate = caseInsensitive ? resolvedCandidate.toLowerCase() : resolvedCandidate;
  const prefix = normBase.endsWith(path.sep) ? normBase : normBase + path.sep;
  return normCandidate.startsWith(prefix);
}

export function resolveAntigravityCacheDirs(
  homeDir = os.homedir(),
  exists: (p: string) => boolean = fs.existsSync,
): { brainDir: string; conversationsDir: string } {
  const root = path.join(homeDir, '.gemini');
  const modern = path.join(root, 'antigravity');
  const legacy = path.join(root, 'antigravity-ide');
  const base =
    exists(path.join(modern, 'brain')) || exists(path.join(modern, 'conversations'))
      ? modern
      : exists(path.join(legacy, 'brain')) || exists(path.join(legacy, 'conversations'))
        ? legacy
        : modern;
  return {
    brainDir: path.join(base, 'brain'),
    conversationsDir: path.join(base, 'conversations'),
  };
}

function resolveRealPath(targetPath: string): string | null {
  let current = path.resolve(targetPath);
  const trailing: string[] = [];
  for (;;) {
    try {
      const real = fs.realpathSync(current);
      return trailing.length > 0 ? path.join(real, ...trailing.reverse()) : real;
    } catch {
      try {
        if (fs.lstatSync(current).isSymbolicLink()) {
          return null;
        }
      } catch {
        // Missing segment
      }
      const parent = path.dirname(current);
      if (parent === current) {
        return path.resolve(targetPath);
      }
      trailing.push(path.basename(current));
      current = parent;
    }
  }
}

function isInsideBaseDir(targetPath: string, baseDir: string): boolean {
  const realTarget = resolveRealPath(targetPath);
  const realBase = resolveRealPath(baseDir);
  if (!realTarget || !realBase) {
    return false;
  }
  return isPathWithinDirectory(realTarget, realBase);
}

async function getDirectorySizeAndMtime(
  dirPath: string,
  depth = 5,
): Promise<{ size: number; latestMtime: number }> {
  if (depth <= 0) {
    return { size: 0, latestMtime: 0 };
  }
  let size = 0;
  let latestMtime = 0;
  try {
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isFile()) {
        try {
          const stat = await fs.promises.lstat(fullPath);
          if (stat.isFile()) {
            size += stat.size;
            latestMtime = Math.max(latestMtime, stat.mtimeMs);
          }
        } catch {
          // Skip unreadable files
        }
      } else if (entry.isDirectory()) {
        const sub = await getDirectorySizeAndMtime(fullPath, depth - 1);
        size += sub.size;
        latestMtime = Math.max(latestMtime, sub.latestMtime);
      }
    }
  } catch {
    // Missing or unreadable directory
  }
  return { size, latestMtime };
}

async function getDirectoryTotalSize(dirPath: string): Promise<number> {
  try {
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
    let total = 0;
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dirPath, entry.name);
      if (entry.isFile()) {
        try {
          total += (await fs.promises.lstat(full)).size;
        } catch {
          // Ignore
        }
      } else if (entry.isDirectory()) {
        total += await getDirectoryTotalSize(full);
      }
    }
    return total;
  } catch {
    return 0;
  }
}

export class CacheCleanerService {
  private readonly brainDir: string;
  private readonly conversationsDir: string;

  constructor(dirs?: { brainDir: string; conversationsDir: string }) {
    const resolved = dirs ?? resolveAntigravityCacheDirs();
    this.brainDir = path.resolve(resolved.brainDir);
    this.conversationsDir = path.resolve(resolved.conversationsDir);
  }

  private async getConversationFilesForId(
    id: string,
  ): Promise<Array<{ path: string; size: number; mtime: number }>> {
    const out: Array<{ path: string; size: number; mtime: number }> = [];
    for (const ext of CONVERSATION_EXTENSIONS) {
      const p = path.join(this.conversationsDir, `${id}${ext}`);
      try {
        const stat = await fs.promises.lstat(p);
        if (stat.isFile()) {
          out.push({ path: p, size: stat.size, mtime: stat.mtimeMs });
        }
      } catch {
        // Missing file
      }
    }
    return out;
  }

  public async getBrainTasks(): Promise<BrainTaskEntry[]> {
    try {
      const entries = await fs.promises.readdir(this.brainDir, { withFileTypes: true });
      const tasks: BrainTaskEntry[] = [];
      for (const entry of entries) {
        if (!entry.isDirectory() || !isValidUuidId(entry.name)) {
          continue;
        }
        const taskPath = path.join(this.brainDir, entry.name);
        if (!isInsideBaseDir(taskPath, this.brainDir)) {
          continue;
        }
        try {
          const [dirMeta, stat, convFiles] = await Promise.all([
            getDirectorySizeAndMtime(taskPath),
            fs.promises.stat(taskPath),
            this.getConversationFilesForId(entry.name),
          ]);
          const activityMs = Math.max(
            dirMeta.latestMtime,
            stat.mtimeMs,
            ...convFiles.map((f) => f.mtime),
          );
          tasks.push({ id: entry.name, size: dirMeta.size, activityMs });
        } catch {
          // Skip vanished task
        }
      }
      return tasks.sort((a, b) => b.activityMs - a.activityMs);
    } catch {
      return [];
    }
  }

  public async getCleanPlan(keepCount = 5): Promise<CleanPlan> {
    const safeKeep = Math.max(0, Math.floor(keepCount));
    const tasks = await this.getBrainTasks();
    const taskIdSet = new Set(tasks.map((t) => t.id));

    const planTasks: CleanPlan['tasks'] = [];
    for (const task of tasks.slice(safeKeep)) {
      const convFiles = await this.getConversationFilesForId(task.id);
      planTasks.push({
        id: task.id,
        size: task.size,
        conversations: convFiles.map((f) => ({ path: f.path, size: f.size })),
      });
    }

    // Orphan UUID conversations without a matching brain directory
    const orphanMap = new Map<
      string,
      { mtime: number; files: Array<{ path: string; size: number; extOrder: number }> }
    >();
    try {
      const entries = await fs.promises.readdir(this.conversationsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const m = CONVERSATION_FILE_PATTERN.exec(entry.name);
        if (!m || !isValidUuidId(m[1]) || taskIdSet.has(m[1])) {
          continue;
        }
        const fullPath = path.join(this.conversationsDir, entry.name);
        try {
          const stat = await fs.promises.lstat(fullPath);
          if (!stat.isFile()) continue;
          const group = orphanMap.get(m[1]) ?? { mtime: 0, files: [] };
          group.mtime = Math.max(group.mtime, stat.mtimeMs);
          group.files.push({
            path: fullPath,
            size: stat.size,
            extOrder: CONVERSATION_EXTENSIONS.indexOf(m[2]),
          });
          orphanMap.set(m[1], group);
        } catch {
          // Skip unreadable
        }
      }
    } catch {
      // Missing conversationsDir
    }

    const sortedOrphans = Array.from(orphanMap.values()).sort((a, b) => b.mtime - a.mtime);
    const orphanConversations = sortedOrphans.slice(safeKeep).flatMap((group) =>
      group.files
        .sort((a, b) => a.extOrder - b.extOrder)
        .map((f) => ({ path: f.path, size: f.size })),
    );

    const sumFiles = (files: CleanPlanFile[]) => files.reduce((s, f) => s + f.size, 0);
    const totalBytes =
      planTasks.reduce((s, t) => s + t.size + sumFiles(t.conversations), 0) +
      sumFiles(orphanConversations);

    return {
      keepCount: safeKeep,
      tasks: planTasks,
      orphanConversations,
      totalBytes,
    };
  }

  public async getSummary(keepCount = 5): Promise<CacheSummaryInfo> {
    const [brainSize, conversationsSize, tasks, plan] = await Promise.all([
      getDirectoryTotalSize(this.brainDir),
      getDirectoryTotalSize(this.conversationsDir),
      this.getBrainTasks(),
      this.getCleanPlan(keepCount),
    ]);
    return {
      totalBytes: brainSize + conversationsSize,
      brainSize,
      conversationsSize,
      taskCount: tasks.length,
      cleanableTaskCount: plan.tasks.length,
      cleanableBytes: plan.totalBytes,
      keepCount,
    };
  }

  private async deleteConversationFilesWalSafe(
    files: CleanPlanFile[],
    result: CleanResult,
  ): Promise<void> {
    const lockedDbStems = new Set<string>();
    for (const file of files) {
      const resolved = path.resolve(file.path);
      if (!isInsideBaseDir(resolved, this.conversationsDir)) {
        result.failedCount++;
        continue;
      }

      const walOrShm = /^(.+\.db)-(?:wal|shm)$/i.exec(resolved);
      if (walOrShm && lockedDbStems.has(walOrShm[1].toLowerCase())) {
        continue;
      }

      try {
        await fs.promises.rm(resolved);
        result.deletedFiles++;
        result.freedBytes += file.size;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          continue;
        }
        if (resolved.toLowerCase().endsWith('.db')) {
          lockedDbStems.add(resolved.toLowerCase());
        }
        result.failedCount++;
      }
    }
  }

  public async executeCleanPlan(plan: CleanPlan): Promise<CleanResult> {
    const result: CleanResult = {
      deletedTasks: 0,
      deletedFiles: 0,
      freedBytes: 0,
      failedCount: 0,
    };

    for (const task of plan.tasks) {
      if (!isValidUuidId(task.id)) {
        result.failedCount++;
        continue;
      }
      const taskPath = path.join(this.brainDir, task.id);
      if (!isInsideBaseDir(taskPath, this.brainDir)) {
        result.failedCount++;
        continue;
      }
      try {
        await fs.promises.rm(taskPath, { recursive: true });
        result.deletedTasks++;
        result.freedBytes += task.size;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          result.failedCount++;
          continue;
        }
      }
      await this.deleteConversationFilesWalSafe(task.conversations, result);
    }

    await this.deleteConversationFilesWalSafe(plan.orphanConversations, result);
    return result;
  }
}
