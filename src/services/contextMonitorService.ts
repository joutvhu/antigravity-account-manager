import type { ContextAgentSummary, ContextWindowInfo } from '../shared/types';
import type { LsClientMachineInfo } from './antigravityApi';

const SERVICE_PATH = '/exa.language_server_pb.LanguageServerService/';
const CASCADE_TYPE = 'CORTEX_TRAJECTORY_TYPE_CASCADE';
const RUNNING_STATUS = 'CASCADE_RUN_STATUS_RUNNING';
const MAX_EXTRA_AGENTS = 6;
const HTTP_TIMEOUT_MS = 6000;

const REQUEST_METADATA = {
  metadata: {
    ideName: 'antigravity',
    extensionName: 'antigravity',
    locale: 'en',
  },
};

export interface ServerTrajectorySummary {
  summary?: string;
  stepCount?: number;
  status?: string;
  lastModifiedTime?: string;
  trajectoryType?: string;
  killed?: boolean;
  trajectoryMetadata?: {
    parentConversationId?: string;
    rootConversationId?: string;
    nestingDepth?: number;
    subagentSpec?: { typeName?: string; role?: string };
    agentScript?: { name?: string };
  };
}

export interface ServerTrajectoriesResponse {
  trajectorySummaries?: Record<string, ServerTrajectorySummary>;
}

export interface ServerGeneratorMetadataResponse {
  generatorMetadata?: Array<{
    chatModel?: {
      responseModel?: string;
      usage?: {
        inputTokens?: number | string;
        cacheReadTokens?: number | string;
      };
      chatStartMetadata?: {
        checkpointIndex?: number;
        contextWindowMetadata?: {
          estimatedTokensUsed?: number | string;
          maxContextTokens?: number | string;
          truncationReason?: string;
        };
      };
    };
  }>;
}

type WindowSnapshot = Pick<
  ContextWindowInfo,
  'usedTokens' | 'maxTokens' | 'model' | 'checkpointIndex' | 'truncated'
>;

function toCount(val: number | string | undefined): number {
  const n = Number(val ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function isSubagentSummary(summary: ServerTrajectorySummary): boolean {
  return (
    Boolean(summary.trajectoryMetadata?.parentConversationId) ||
    (summary.trajectoryMetadata?.nestingDepth ?? 0) > 0
  );
}

function getAgentLabel(cascadeId: string, summary: ServerTrajectorySummary): string {
  return (
    summary.trajectoryMetadata?.subagentSpec?.role ||
    summary.summary ||
    summary.trajectoryMetadata?.agentScript?.name ||
    summary.trajectoryMetadata?.subagentSpec?.typeName ||
    cascadeId.slice(0, 8)
  );
}

export function pickCurrentTrajectory(
  summaries: Record<string, ServerTrajectorySummary>,
): [string, ServerTrajectorySummary] | null {
  const cascades = Object.entries(summaries).filter(([, summary]) => {
    const type = summary.trajectoryType;
    return type === undefined || type === CASCADE_TYPE;
  });
  if (cascades.length === 0) {
    return null;
  }
  const topLevel = cascades.filter(([, s]) => !isSubagentSummary(s));
  const pool = topLevel.length > 0 ? topLevel : cascades;
  let best = pool[0];
  let bestModified = Date.parse(best[1].lastModifiedTime ?? '') || 0;
  for (let i = 1; i < pool.length; i++) {
    const modified = Date.parse(pool[i][1].lastModifiedTime ?? '') || 0;
    if (modified > bestModified) {
      best = pool[i];
      bestModified = modified;
    }
  }
  return best;
}

export function pickExtraAgents(
  summaries: Record<string, ServerTrajectorySummary>,
  primaryId: string,
): Array<[string, ServerTrajectorySummary]> {
  const candidates = Object.entries(summaries).filter(([id, summary]) => {
    if (id === primaryId || summary.killed) return false;
    const type = summary.trajectoryType;
    if (type !== undefined && type !== CASCADE_TYPE) return false;
    const meta = summary.trajectoryMetadata;
    const belongsToPrimary =
      meta?.rootConversationId === primaryId || meta?.parentConversationId === primaryId;
    const isParallelRunning = !isSubagentSummary(summary) && summary.status === RUNNING_STATUS;
    return belongsToPrimary || isParallelRunning;
  });

  candidates.sort(([, a], [, b]) => {
    const aRun = a.status === RUNNING_STATUS ? 1 : 0;
    const bRun = b.status === RUNNING_STATUS ? 1 : 0;
    if (bRun !== aRun) return bRun - aRun;
    return (
      (Date.parse(b.lastModifiedTime ?? '') || 0) -
      (Date.parse(a.lastModifiedTime ?? '') || 0)
    );
  });

  return candidates.slice(0, MAX_EXTRA_AGENTS);
}

export function extractLatestContextWindow(
  data: ServerGeneratorMetadataResponse | undefined,
): WindowSnapshot | null {
  const calls = data?.generatorMetadata ?? [];
  for (let i = calls.length - 1; i >= 0; i--) {
    const chatModel = calls[i].chatModel;
    const start = chatModel?.chatStartMetadata;
    const win = start?.contextWindowMetadata;
    const maxTokens = Number(win?.maxContextTokens ?? 0);
    if (!win || !(maxTokens > 0)) {
      continue;
    }
    const usage = chatModel?.usage;
    const estimated = toCount(win.estimatedTokensUsed);
    const sent = toCount(usage?.inputTokens) + toCount(usage?.cacheReadTokens);
    return {
      usedTokens: Math.max(estimated, sent),
      maxTokens,
      model: chatModel?.responseModel,
      checkpointIndex: start?.checkpointIndex,
      truncated: Boolean(win.truncationReason),
    };
  }
  return null;
}

export class ContextMonitorService {
  private readonly windowCache = new Map<
    string,
    { stepCount: number; window: WindowSnapshot }
  >();
  private readonly preferredProtocol = new Map<string, 'http' | 'https'>();

  public clearCache(): void {
    this.windowCache.clear();
  }

  private async postLs<T>(
    target: LsClientMachineInfo,
    method: string,
    body: unknown,
  ): Promise<T | null> {
    const key = `${target.host || '127.0.0.1'}:${target.port}`;
    const host = target.host || '127.0.0.1';
    const protocols: Array<'http' | 'https'> =
      this.preferredProtocol.get(key) === 'https' ? ['https', 'http'] : ['http', 'https'];

    for (const proto of protocols) {
      try {
        const res = await fetch(`${proto}://${host}:${target.port}${SERVICE_PATH}${method}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Connect-Protocol-Version': '1',
            'x-codeium-csrf-token': target.csrfToken,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
        });
        if (!res.ok) {
          return null;
        }
        this.preferredProtocol.set(key, proto);
        return (await res.json()) as T;
      } catch {
        // Try next protocol fallback on loopback
      }
    }
    return null;
  }

  private async fetchWindow(
    target: LsClientMachineInfo,
    cascadeId: string,
    stepCount: number,
  ): Promise<WindowSnapshot | null> {
    const cached = this.windowCache.get(cascadeId);
    if (cached && cached.stepCount === stepCount) {
      return cached.window;
    }

    const resp = await this.postLs<ServerGeneratorMetadataResponse>(
      target,
      'GetCascadeTrajectoryGeneratorMetadata',
      { ...REQUEST_METADATA, cascadeId },
    );
    const latest = extractLatestContextWindow(resp ?? undefined);
    if (!latest) {
      return null;
    }
    this.windowCache.set(cascadeId, { stepCount, window: latest });
    return latest;
  }

  public async fetchContext(
    machines: LsClientMachineInfo[],
  ): Promise<ContextWindowInfo | null> {
    const target = machines.find((m) => m.port > 0 && m.csrfToken);
    if (!target) {
      return null;
    }

    const list = await this.postLs<ServerTrajectoriesResponse>(
      target,
      'GetAllCascadeTrajectories',
      REQUEST_METADATA,
    );
    if (!list?.trajectorySummaries) {
      return null;
    }

    const summaries = list.trajectorySummaries;
    for (const cachedId of this.windowCache.keys()) {
      if (!(cachedId in summaries)) {
        this.windowCache.delete(cachedId);
      }
    }

    const current = pickCurrentTrajectory(summaries);
    if (!current) {
      return null;
    }
    const [cascadeId, summary] = current;
    const stepCount = Number(summary.stepCount ?? 0);
    const primaryWindow = await this.fetchWindow(target, cascadeId, stepCount);
    if (!primaryWindow) {
      return null;
    }

    const extra = pickExtraAgents(summaries, cascadeId);
    const agentsRaw = await Promise.all(
      extra.map(async ([agentId, agentSummary]): Promise<ContextAgentSummary | null> => {
        const agentSteps = Number(agentSummary.stepCount ?? 0);
        const win = await this.fetchWindow(target, agentId, agentSteps);
        if (!win || !(win.maxTokens > 0)) {
          return null;
        }
        return {
          cascadeId: agentId,
          label: getAgentLabel(agentId, agentSummary),
          isSubagent: isSubagentSummary(agentSummary),
          running: agentSummary.status === RUNNING_STATUS,
          usedTokens: win.usedTokens,
          maxTokens: win.maxTokens,
        };
      }),
    );

    const agents = agentsRaw.filter((a): a is ContextAgentSummary => a !== null);

    return {
      cascadeId,
      title: summary.summary ?? '',
      running: summary.status === RUNNING_STATUS,
      ...primaryWindow,
      ...(agents.length > 0 ? { agents } : {}),
      fetchedAt: Date.now(),
    };
  }
}
