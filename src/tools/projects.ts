import { z } from 'zod';
import type { AxiosInstance } from 'axios';

import { resolveProjectIri } from '../client.js';

function summariseProject(p: Record<string, any>) {
  return {
    id: p.id,
    key: p.key,
    number: p.number,
    name: p.name,
    description: p.description,
    status: p.status,
    customer: p.customer,
    color: p.color,
    isArchived: p.isArchived,
    isPrivate: p.isPrivate,
    isRetainer: p.isRetainer,
    isExternal: p.isExternal,
    startsOn: p.startsOn,
    dueOn: p.dueOn,
    tags: p.tags ?? [],
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

export const projectTools = {
  list: {
    description:
      'List projects in the active workspace. By default excludes archived projects. ' +
      'Returns name, key, status, customer IRI, dates, and tags.',
    inputSchema: z.object({
      includeArchived: z.boolean().default(false),
      customerIri: z.string().optional(),
      limit: z.number().int().min(1).max(200).default(50),
    }),
    handler: async (
      client: AxiosInstance,
      args: { includeArchived?: boolean; customerIri?: string; limit: number },
    ) => {
      const params: Record<string, string | number> = {
        itemsPerPage: args.limit,
        'order[updatedAt]': 'desc',
      };
      if (!args.includeArchived) params.isArchived = 'false';
      if (args.customerIri) params.customer = args.customerIri;
      const { data } = await client.get('/projects', { params });
      const rows = (data['hydra:member'] ?? data.member ?? []).map(summariseProject);
      return { projects: rows, total: data['hydra:totalItems'] ?? rows.length };
    },
  },

  get: {
    description: 'Fetch a single project by UUID, IRI, or key (e.g. "WORK").',
    inputSchema: z.object({
      project: z.string(),
    }),
    handler: async (client: AxiosInstance, args: { project: string }) => {
      const iri = await resolveProjectIri(client, args.project);
      const { data } = await client.get(iri);
      return summariseProject(data);
    },
  },

  board: {
    description:
      'Return the kanban board for a project — one entry per status column ' +
      'with the tasks currently in it. Closed tasks are included.',
    inputSchema: z.object({
      project: z.string(),
    }),
    handler: async (client: AxiosInstance, args: { project: string }) => {
      const projectIri = await resolveProjectIri(client, args.project);
      const [statusesRes, tasksRes] = await Promise.all([
        // Explicit high page size so a workspace with many statuses doesn't lose
        // whole columns to the default page size.
        client.get('/task_statuses', { params: { 'order[position]': 'asc', itemsPerPage: 200 } }),
        client.get('/tasks', {
          params: { project: projectIri, itemsPerPage: 200, 'order[position]': 'asc' },
        }),
      ]);
      const statuses = statusesRes.data['hydra:member'] ?? statusesRes.data.member ?? [];
      const tasks = tasksRes.data['hydra:member'] ?? tasksRes.data.member ?? [];
      // Surface truncation rather than silently showing a partial board.
      const totalTasks = tasksRes.data['hydra:totalItems'] ?? tasksRes.data.totalItems ?? tasks.length;

      const byStatus: Record<string, any[]> = {};
      for (const t of tasks) {
        if (!t.status) continue;
        (byStatus[t.status] ??= []).push({
          id: t.id,
          identifier: t.identifier,
          title: t.title,
          priority: t.priority,
          assignees: t.assignees ?? [],
          tags: t.tags ?? [],
        });
      }

      return {
        project: projectIri,
        // `truncated` is true when the project has more tasks than one page —
        // the board then shows only the first 200 (by position).
        truncated: tasks.length < totalTasks,
        totalTasks,
        columns: statuses.map((s: any) => ({
          status: s['@id'],
          name: s.name,
          isCompleted: s.isCompleted ?? false,
          tasks: byStatus[s['@id']] ?? [],
        })),
      };
    },
  },

  create: {
    description: 'Create a new project. Number is auto-filled from the workspace pattern if blank.',
    inputSchema: z.object({
      name: z.string().min(1),
      key: z.string().min(1).max(16).describe('Project key for task identifiers — e.g. "WORK"'),
      customerIri: z.string().optional(),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#6366f1'),
      isPrivate: z.boolean().default(false),
      isRetainer: z.boolean().default(false),
    }),
    handler: async (
      client: AxiosInstance,
      args: {
        name: string;
        key: string;
        customerIri?: string;
        color: string;
        isPrivate: boolean;
        isRetainer: boolean;
      },
    ) => {
      // Pick a default project status.
      const { data: statuses } = await client.get('/project_statuses', { params: { itemsPerPage: 50 } });
      const list = statuses['hydra:member'] ?? statuses.member ?? [];
      const defaultStatus = list[0];
      if (!defaultStatus) throw new Error('Workspace has no project statuses configured.');

      const payload: Record<string, unknown> = {
        name: args.name,
        key: args.key.toUpperCase(),
        color: args.color,
        isPrivate: args.isPrivate,
        isRetainer: args.isRetainer,
        status: defaultStatus['@id'],
      };
      if (args.customerIri) payload.customer = args.customerIri;

      const { data } = await client.post('/projects', payload);
      return summariseProject(data);
    },
  },

  archive: {
    description: 'Set isArchived=true on a project. Reversible via update.',
    inputSchema: z.object({
      project: z.string(),
    }),
    handler: async (client: AxiosInstance, args: { project: string }) => {
      const iri = await resolveProjectIri(client, args.project);
      const { data } = await client.patch(
        iri,
        { isArchived: true },
        { headers: { 'Content-Type': 'application/merge-patch+json' } },
      );
      return summariseProject(data);
    },
  },
};
