import axios, { type AxiosInstance } from 'axios';

/**
 * Thin axios wrapper over the Worktide REST API.
 *
 * Authentication uses a Personal Access Token (PAT) created under
 * `/access-tokens` in the Worktide SPA. The PAT travels in a
 * dedicated `X-Worktide-Token` header — Worktide reserves
 * `Authorization: Bearer` for short-lived JWTs and refuses PATs
 * sent that way (the two firewalls would otherwise compete).
 *
 * Workspace selection: pass `WORKTIDE_WORKSPACE_ID` to scope every
 * request via the X-Workspace-Id header, otherwise Worktide picks the
 * user's first membership.
 */
export function buildClient(): AxiosInstance {
  const base = process.env.WORKTIDE_API_URL?.replace(/\/$/, '') ?? '';
  const token = process.env.WORKTIDE_API_TOKEN ?? '';
  const workspaceId = process.env.WORKTIDE_WORKSPACE_ID ?? '';

  if (!base) {
    throw new Error(
      'WORKTIDE_API_URL is required (e.g. https://api.worktide.example.com/v1).',
    );
  }
  if (!token) {
    throw new Error(
      'WORKTIDE_API_TOKEN is required — create one under /access-tokens in the SPA.',
    );
  }
  if (!token.startsWith('wt_pat_')) {
    throw new Error(
      'WORKTIDE_API_TOKEN must be a Personal Access Token (prefix wt_pat_). JWTs are not supported.',
    );
  }

  const client = axios.create({
    baseURL: base,
    headers: {
      Accept: 'application/ld+json',
      'Content-Type': 'application/ld+json',
      'X-Worktide-Token': token,
      ...(workspaceId ? { 'X-Workspace-Id': workspaceId } : {}),
    },
    timeout: 15_000,
  });

  // Surface API errors with a user-readable message instead of axios's
  // default "Request failed with status code 422" so MCP tool results
  // explain why the call didn't land.
  client.interceptors.response.use(
    (r) => r,
    (err) => {
      const payload = err.response?.data;
      const detail =
        payload?.['hydra:description'] ??
        payload?.detail ??
        payload?.message ??
        payload?.title;
      if (detail) {
        err.message = `[${err.response.status}] ${detail}`;
      }
      return Promise.reject(err);
    },
  );

  return client;
}

/**
 * For PATCH calls API Platform expects application/merge-patch+json.
 * Use this rather than building the header in every tool.
 */
export async function mergePatch<T = unknown>(
  client: AxiosInstance,
  path: string,
  body: Record<string, unknown>,
): Promise<T> {
  const { data } = await client.patch<T>(path, body, {
    headers: { 'Content-Type': 'application/merge-patch+json' },
  });
  return data;
}

/** Turn a project key (e.g. "WORK") into the project IRI. */
export async function resolveProjectIri(
  client: AxiosInstance,
  keyOrId: string,
): Promise<string> {
  // ID-shaped string passes through.
  if (/^[0-9a-f-]{36}$/i.test(keyOrId)) {
    return `/v1/projects/${keyOrId}`;
  }
  // Treat anything else as a key — exact match.
  const { data } = await client.get('/projects', {
    params: { key: keyOrId.toUpperCase() },
  });
  const member = data['hydra:member'] ?? data.member ?? [];
  if (member.length === 0) {
    throw new Error(`Project "${keyOrId}" not found.`);
  }
  return member[0]['@id'];
}
