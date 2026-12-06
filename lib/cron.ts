import cron from 'node-cron';
import { sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { syncAvailableIsmReleases } from '@/lib/frameworks/sync';
import { runDueAssuranceConnectors } from '@/lib/connectors/run';
import { isAirGappedMode } from '@/lib/auth/sso-config';

export type JobStatus = {
  name: string;
  schedule: string;
  lastRunAt: string | null;
  lastCompletedAt: string | null;
  nextRunAt: string | null;
  lastStatus: 'success' | 'error' | 'running' | null;
  lastError: string | null;
};

const globalStatusesKey = '__oakattest_job_statuses__' as const;
const globalTasksKey = '__oakattest_cron_tasks__' as const;
const globalRunningKey = '__oakattest_running_jobs__' as const;

type CronTask = ReturnType<typeof cron.schedule>;

const jobDefinitions = [
  {
    name: 'ISM releases',
    lockKey: 782462101,
    requiresOutboundNetwork: true,
    schedule: process.env.ISM_RELEASE_SYNC_CRON ?? '0 3 * * *',
    run: async () => syncAvailableIsmReleases(),
  },
  {
    name: 'Assurance connectors',
    lockKey: 782462102,
    requiresOutboundNetwork: false,
    schedule: process.env.ASSURANCE_CONNECTOR_CRON ?? '*/5 * * * *',
    run: async () => runDueAssuranceConnectors(),
  },
] as const;

function statusMap(): Map<string, JobStatus> {
  const global = globalThis as unknown as Record<string, Map<string, JobStatus>>;
  if (!global[globalStatusesKey]) global[globalStatusesKey] = new Map();
  return global[globalStatusesKey];
}

function taskMap(): Map<string, CronTask> {
  const global = globalThis as unknown as Record<string, Map<string, CronTask>>;
  if (!global[globalTasksKey]) global[globalTasksKey] = new Map();
  return global[globalTasksKey];
}

function runningSet(): Set<string> {
  const global = globalThis as unknown as Record<string, Set<string>>;
  if (!global[globalRunningKey]) global[globalRunningKey] = new Set();
  return global[globalRunningKey];
}

function ensureStatus(name: string, schedule: string) {
  const statuses = statusMap();
  const existing = statuses.get(name);
  if (existing) {
    existing.schedule = schedule;
    return existing;
  }
  const status: JobStatus = {
    name,
    schedule,
    lastRunAt: null,
    lastCompletedAt: null,
    nextRunAt: null,
    lastStatus: null,
    lastError: null,
  };
  statuses.set(name, status);
  return status;
}

async function withAdvisoryLock<T>(
  lockKey: number,
  fn: () => Promise<T>,
): Promise<{ acquired: boolean; result?: T }> {
  // Uses transaction-scoped advisory lock (`pg_try_advisory_xact_lock`) or
  // session lock inside a short check; we use a session advisory lock paired
  // with explicit unlock in finally so multi-replica ECS / Azure Container Apps
  // instances never execute the same scheduled job concurrently.
  let acquired = false;
  try {
    const rows = await db.execute<{ locked: boolean }>(
      sql`select pg_try_advisory_lock(${lockKey}) as locked`,
    );
    acquired = Boolean(rows[0]?.locked);
  } catch {
    // If DB is temporarily unavailable, skip cleanly rather than running unsafely.
    return { acquired: false };
  }

  if (!acquired) return { acquired: false };
  try {
    const result = await fn();
    return { acquired: true, result };
  } finally {
    await db
      .execute(sql`select pg_advisory_unlock(${lockKey})`)
      .catch(() => {});
  }
}

async function runJob(jobName: string): Promise<boolean> {
  const job = jobDefinitions.find((definition) => definition.name === jobName);
  if (!job) throw new Error(`Unknown job: ${jobName}`);

  if (job.requiresOutboundNetwork && isAirGappedMode()) {
    return false;
  }

  const running = runningSet();
  if (running.has(job.name)) return false;
  running.add(job.name);

  const status = ensureStatus(job.name, job.schedule);

  try {
    const lockedRun = await withAdvisoryLock(job.lockKey, async () => {
      status.lastRunAt = new Date().toISOString();
      status.lastCompletedAt = null;
      status.lastStatus = 'running';
      status.lastError = null;
      return job.run();
    });

    if (!lockedRun.acquired) {
      return false;
    }

    const result = lockedRun.result!;
    if (result.errorCount > 0) {
      status.lastStatus = 'error';
      status.lastError = result.errors.join('; ');
    } else {
      status.lastStatus = 'success';
      status.lastError = null;
    }
    status.lastCompletedAt = new Date().toISOString();
  } catch (err) {
    status.lastStatus = 'error';
    status.lastError = (err as Error).message;
    status.lastCompletedAt = new Date().toISOString();
  } finally {
    running.delete(job.name);
  }
  return true;
}

export function getJobStatuses(): JobStatus[] {
  const tasks = taskMap();
  return Array.from(statusMap().values()).map((job) => {
    const task = tasks.get(job.name);
    let nextRunAt: string | null = null;
    if (task) {
      try {
        const next = task.getNextRun();
        if (next instanceof Date) nextRunAt = next.toISOString();
      } catch {
        // node-cron can throw if a task has not fully initialised.
      }
    }
    return { ...job, nextRunAt };
  });
}

export async function triggerJob(jobName: string): Promise<{ success: boolean; error?: string }> {
  await runJob(jobName);
  const status = statusMap().get(jobName);
  if (status?.lastStatus === 'error') {
    return { success: false, error: status.lastError ?? 'Unknown error' };
  }
  return { success: true };
}

export function startCronJobs(): void {
  if (process.env.CRON_ENABLED === 'false') {
    console.info('[cron] In-process cron disabled (CRON_ENABLED=false).');
    return;
  }

  const tasks = taskMap();
  const timezone = process.env.CRON_TIMEZONE ?? 'Australia/Sydney';

  for (const job of jobDefinitions) {
    ensureStatus(job.name, job.schedule);
    if (job.requiresOutboundNetwork && isAirGappedMode()) {
      console.info(`[cron] Skipping ${job.name} in air-gapped mode.`);
      continue;
    }
    if (tasks.has(job.name)) continue;
    if (!cron.validate(job.schedule)) {
      console.error(`[cron] Invalid schedule for ${job.name}: ${job.schedule}`);
      continue;
    }

    const task = cron.schedule(
      job.schedule,
      () => {
        void runJob(job.name);
      },
      { timezone },
    );
    tasks.set(job.name, task);
    console.log(`[cron] Registered ${job.name} (${job.schedule}, ${timezone})`);
  }
}
