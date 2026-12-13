import { generateId } from './crypto';
import { ConnectorInstallation } from './types';

export interface GitHubIssueRecord {
  issueNumber: number;
  repositoryId: string;
  repositoryFullName: string;
  title: string;
  body: string;
  assigneeLogin: string;
  labels: string[];
  url: string;
  reconciliationMarker: string;
  state: 'open' | 'closed';
  createdAt: string;
}

export interface CreateIssueInput {
  installation: ConnectorInstallation;
  title: string;
  body: string;
  assigneeLogin: string;
  labels: string[];
  idempotencyKey: string;
  reconciliationMarker: string;
}

export interface CreateIssueOutcome {
  outcome: 'SUCCEEDED' | 'TIMEOUT_UNKNOWN' | 'FAILED';
  issue?: GitHubIssueRecord;
  errorMessage?: string;
}

export interface GitHubConnectorContract {
  readonly mode: 'fake' | 'github_app';
  readonly isMock: boolean;
  checkDuplicates(
    repositoryId: string,
    title: string
  ): Promise<{ similarIssues: GitHubIssueRecord[] }>;
  createIssue(input: CreateIssueInput): Promise<CreateIssueOutcome>;
  reconcileByMarker(
    repositoryId: string,
    reconciliationMarker: string
  ): Promise<{ found: boolean; issue?: GitHubIssueRecord; indexingDelayed?: boolean }>;
  listIssues(repositoryId?: string): GitHubIssueRecord[];
}

export interface FakeConnectorFaultConfig {
  /** Simulates provider creating the issue remotely and then timing out before HTTP response arrives (T08). */
  timeoutAfterCreate: boolean;
  /** Number of reconciliation checks that experience GitHub search indexing lag before marker becomes visible. */
  reconciliationDelayChecks: number;
  /** Simulates hard provider failure (e.g. 502) without creating remote issue. */
  failHard: boolean;
}

/**
 * Deterministic Fake GitHub Issues Adapter for offline development and CI tests.
 * Explicitly marked isMock=true so receipts are never misrepresented as live GitHub writes.
 */
export class FakeGitHubAdapter implements GitHubConnectorContract {
  public readonly mode = 'fake' as const;
  public readonly isMock = true;
  private nextIssueNumber = 418;
  private issues: GitHubIssueRecord[] = [];
  private markerSearchAttempts = new Map<string, number>();
  public faults: FakeConnectorFaultConfig = {
    timeoutAfterCreate: false,
    reconciliationDelayChecks: 0,
    failHard: false,
  };

  constructor() {
    this.seedDefaults();
  }

  public seedDefaults(): void {
    this.issues = [
      {
        issueNumber: 392,
        repositoryId: 'repo_acme_auth_42',
        repositoryFullName: 'acme/auth-gateway',
        title: 'Legacy OAuth2 implicit flow deprecation warning',
        body: 'Historical issue for v3.9 cleanup.',
        assigneeLogin: 'priya-nair',
        labels: ['auth'],
        url: 'https://github.com/acme/auth-gateway/issues/392',
        reconciliationMarker: 'echomind-marker-seed-392',
        state: 'closed',
        createdAt: '2026-10-12T09:00:00Z',
      },
    ];
    this.nextIssueNumber = 418;
    this.markerSearchAttempts.clear();
  }

  public async checkDuplicates(
    repositoryId: string,
    title: string
  ): Promise<{ similarIssues: GitHubIssueRecord[] }> {
    const queryWords = new Set(
      title
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length > 3)
    );
    const similarIssues = this.issues.filter((issue) => {
      if (issue.repositoryId !== repositoryId || issue.state !== 'open') return false;
      const issueWords = issue.title
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length > 3);
      const overlap = issueWords.filter((w) => queryWords.has(w)).length;
      return overlap >= 3 || issue.title.toLowerCase() === title.toLowerCase();
    });
    return { similarIssues };
  }

  public async createIssue(input: CreateIssueInput): Promise<CreateIssueOutcome> {
    if (!input.installation.writesEnabled) {
      return {
        outcome: 'FAILED',
        errorMessage: `Connector writes disabled for ${input.installation.repositoryFullName}: ${
          input.installation.killSwitchReason || 'administrative disable'
        }`,
      };
    }

    const invalidLabels = input.labels.filter(
      (l) => !input.installation.allowedLabels.includes(l)
    );
    if (invalidLabels.length > 0) {
      return {
        outcome: 'FAILED',
        errorMessage: `Unrecognized repository labels: ${invalidLabels.join(', ')}`,
      };
    }

    if (this.faults.failHard) {
      return {
        outcome: 'FAILED',
        errorMessage: 'Simulated GitHub API 502 Bad Gateway before issue persistence.',
      };
    }

    const issueNumber = this.nextIssueNumber++;
    const created: GitHubIssueRecord = {
      issueNumber,
      repositoryId: input.installation.repositoryId,
      repositoryFullName: input.installation.repositoryFullName,
      title: input.title,
      body: `${input.body}\n\n<!-- echomind-reconcile:${input.reconciliationMarker} -->`,
      assigneeLogin: input.assigneeLogin,
      labels: [...input.labels],
      url: `https://github.com/${input.installation.repositoryFullName}/issues/${issueNumber}`,
      reconciliationMarker: input.reconciliationMarker,
      state: 'open',
      createdAt: new Date().toISOString(),
    };

    // Persist remotely on mock GitHub
    this.issues.push(created);

    // T08: Simulate network timeout AFTER remote creation succeeded (one-shot)
    if (this.faults.timeoutAfterCreate) {
      this.faults.timeoutAfterCreate = false;
      return {
        outcome: 'TIMEOUT_UNKNOWN',
        errorMessage:
          'Upstream GitHub HTTP timeout after request dispatch; remote issue outcome is UNKNOWN and requires reconciliation before any retry.',
      };
    }

    return { outcome: 'SUCCEEDED', issue: created };
  }

  public async reconcileByMarker(
    repositoryId: string,
    reconciliationMarker: string
  ): Promise<{ found: boolean; issue?: GitHubIssueRecord; indexingDelayed?: boolean }> {
    const attempt = (this.markerSearchAttempts.get(reconciliationMarker) ?? 0) + 1;
    this.markerSearchAttempts.set(reconciliationMarker, attempt);

    // Simulate GitHub Search API eventual consistency visibility lag
    if (attempt <= this.faults.reconciliationDelayChecks) {
      return { found: false, indexingDelayed: true };
    }

    const match = this.issues.find(
      (i) => i.repositoryId === repositoryId && i.reconciliationMarker === reconciliationMarker
    );
    if (!match) {
      return { found: false, indexingDelayed: false };
    }
    return { found: true, issue: match, indexingDelayed: false };
  }

  public listIssues(repositoryId?: string): GitHubIssueRecord[] {
    if (!repositoryId) return [...this.issues];
    return this.issues.filter((i) => i.repositoryId === repositoryId);
  }
}

/**
 * Real GitHub App Installation Issues Adapter (Sandbox/Production only).
 * Never invoked unless CONNECTOR_MODE=github_app with explicit installation credentials.
 */
export class GitHubAppIssuesAdapter implements GitHubConnectorContract {
  public readonly mode = 'github_app' as const;
  public readonly isMock = false;
  private readonly apiBaseUrl: string;
  private readonly installationToken: string;

  constructor(opts: { apiBaseUrl?: string; installationToken: string }) {
    this.apiBaseUrl = (opts.apiBaseUrl || 'https://api.github.com').replace(/\/$/, '');
    this.installationToken = opts.installationToken;
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.installationToken}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'EchoMind-GitHubApp-Connector/0.3',
      'Content-Type': 'application/json',
    };
  }

  public async checkDuplicates(
    repositoryId: string,
    title: string
  ): Promise<{ similarIssues: GitHubIssueRecord[] }> {
    const q = encodeURIComponent(`repo:${repositoryId} is:issue is:open ${title.slice(0, 64)}`);
    const resp = await fetch(`${this.apiBaseUrl}/search/issues?q=${q}&per_page=5`, {
      headers: this.headers(),
    });
    if (!resp.ok) return { similarIssues: [] };
    const data = (await resp.json()) as { items?: Array<Record<string, unknown>> };
    return {
      similarIssues: (data.items ?? []).map((item) => ({
        issueNumber: Number(item.number),
        repositoryId,
        repositoryFullName: repositoryId,
        title: String(item.title ?? ''),
        body: String(item.body ?? ''),
        assigneeLogin: String((item.assignee as Record<string, unknown>)?.login ?? ''),
        labels: [],
        url: String(item.html_url ?? ''),
        reconciliationMarker: '',
        state: 'open',
        createdAt: String(item.created_at ?? new Date().toISOString()),
      })),
    };
  }

  public async createIssue(input: CreateIssueInput): Promise<CreateIssueOutcome> {
    if (!input.installation.writesEnabled) {
      return { outcome: 'FAILED', errorMessage: 'Connector installation writes disabled.' };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const resp = await fetch(
        `${this.apiBaseUrl}/repos/${input.installation.repositoryFullName}/issues`,
        {
          method: 'POST',
          headers: this.headers(),
          signal: controller.signal,
          body: JSON.stringify({
            title: input.title,
            body: `${input.body}\n\n<!-- echomind-reconcile:${input.reconciliationMarker} -->`,
            assignees: [input.assigneeLogin],
            labels: input.labels,
          }),
        }
      );
      if (!resp.ok) {
        return {
          outcome: 'FAILED',
          errorMessage: `GitHub API returned HTTP ${resp.status}`,
        };
      }
      const data = (await resp.json()) as Record<string, unknown>;
      return {
        outcome: 'SUCCEEDED',
        issue: {
          issueNumber: Number(data.number),
          repositoryId: input.installation.repositoryId,
          repositoryFullName: input.installation.repositoryFullName,
          title: String(data.title ?? input.title),
          body: String(data.body ?? input.body),
          assigneeLogin: input.assigneeLogin,
          labels: input.labels,
          url: String(data.html_url ?? ''),
          reconciliationMarker: input.reconciliationMarker,
          state: 'open',
          createdAt: String(data.created_at ?? new Date().toISOString()),
        },
      };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      return {
        outcome: isAbort ? 'TIMEOUT_UNKNOWN' : 'TIMEOUT_UNKNOWN',
        errorMessage: `Network/timeout error after dispatch (${generateId('err')}): reconcile required.`,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  public async reconcileByMarker(
    repositoryId: string,
    reconciliationMarker: string
  ): Promise<{ found: boolean; issue?: GitHubIssueRecord; indexingDelayed?: boolean }> {
    const q = encodeURIComponent(`repo:${repositoryId} is:issue "${reconciliationMarker}" in:body`);
    const resp = await fetch(`${this.apiBaseUrl}/search/issues?q=${q}&per_page=3`, {
      headers: this.headers(),
    });
    if (!resp.ok) return { found: false, indexingDelayed: true };
    const data = (await resp.json()) as { items?: Array<Record<string, unknown>> };
    const first = data.items?.[0];
    if (!first) return { found: false, indexingDelayed: true };
    return {
      found: true,
      issue: {
        issueNumber: Number(first.number),
        repositoryId,
        repositoryFullName: repositoryId,
        title: String(first.title ?? ''),
        body: String(first.body ?? ''),
        assigneeLogin: String((first.assignee as Record<string, unknown>)?.login ?? ''),
        labels: [],
        url: String(first.html_url ?? ''),
        reconciliationMarker,
        state: 'open',
        createdAt: String(first.created_at ?? new Date().toISOString()),
      },
    };
  }

  public listIssues(): GitHubIssueRecord[] {
    return [];
  }
}
