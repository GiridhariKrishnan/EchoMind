import crypto from 'node:crypto';
import net from 'node:net';

/**
 * Deterministic canonical JSON serialization with sorted keys.
 * Guarantees identical payload digests across serialization order variations.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

export function computePayloadDigest(payload: {
  tenantId: string;
  projectId: string;
  revision: number;
  policyVersion: string;
  evidenceVersion: string;
  resolvedTargets: Record<string, unknown>;
  hiddenExecutionMetadata: Record<string, unknown>;
  operations: Array<{
    operationId: string;
    kind: string;
    idempotencyKey: string;
    dependsOn: string[];
    args: Record<string, unknown>;
    beforeValues: Record<string, unknown>;
    afterValues: Record<string, unknown>;
  }>;
}): string {
  return sha256Hex(canonicalJson(payload));
}

export function isPrivateOrLoopbackIp(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (version === 6) {
    const lower = ip.toLowerCase();
    return (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80') ||
      lower.startsWith('::ffff:127.') ||
      lower.startsWith('::ffff:10.') ||
      lower.startsWith('::ffff:169.254.') ||
      lower.startsWith('::ffff:192.168.')
    );
  }
  return false;
}

export interface UrlValidationResult {
  allowed: boolean;
  reason?: string;
  normalizedUrl?: string;
}

/**
 * Strict SSRF guard for URL document ingestion.
 * Blocks non-HTTP(S) schemes, credentials in URL, localhost, metadata IPs, and private CIDRs.
 */
export function validateSafeIngestionUrl(rawUrl: string): UrlValidationResult {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { allowed: false, reason: 'Invalid URL syntax.' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { allowed: false, reason: `Disallowed URL scheme: ${parsed.protocol}` };
  }

  if (parsed.username || parsed.password) {
    return { allowed: false, reason: 'Embedded URL credentials are forbidden.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    return { allowed: false, reason: `Blocked internal/local hostname: ${host}` };
  }

  const strippedHost = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (net.isIP(strippedHost) && isPrivateOrLoopbackIp(strippedHost)) {
    return { allowed: false, reason: `Blocked private/loopback IP address: ${strippedHost}` };
  }

  return { allowed: true, normalizedUrl: parsed.toString() };
}

export function generateId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}
