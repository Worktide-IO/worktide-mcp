import { randomBytes } from 'node:crypto';

import { z } from 'zod';
import type { AxiosInstance } from 'axios';

import { mergePatch, resolveProjectIri } from '../client.js';

/**
 * Task tools — read + write. Identifiers (WORK-123) are accepted in
 * place of UUIDs throughout because users dictate them; the resolve
 * step happens in each tool body via a small lookup.
 */

const isUuid = (s: string) => /^[0-9a-f-]{36}$/i.test(s);

async function resolveTaskIri(client: AxiosInstance, taskRef: string): Promise<string> {
  if (taskRef.startsWith('/v1/tasks/')) return taskRef;
  if (isUuid(taskRef)) return `/v1/tasks/${taskRef}`;
  const { data } = await client.get('/tasks', { params: { identifier: taskRef.toUpperCase() } });
  const m = data['hydra:member'] ?? data.member ?? [];
  if (m.length === 0) throw new Error(`Task "${taskRef}" not found.`);
  return m[0]['@id'];
}

function summariseTask(t: Record<string, any>) {
  return {
    id: t.id,
    identifier: t.identifier,
    title: t.title,
    priority: t.priority,
    status: t.status,
    project: t.project,
    parent: t.parent,
    assignees: t.assignees ?? [],
    tags: t.tags ?? [],
    dueOn: t.dueOn,
    startOn: t.startOn,
    closedOn: t.closedOn,
    isPrio: t.isPrio,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

export const taskTools = {
  search: {
    description:
      'Search tasks by title (partial match) and optional filters. Returns up to 25 tasks ' +
      'with their identifier, title, status, project IRI, due date, assignees, and tags.',
    inputSchema: z.object({
      query: z.string().optional().describe('Partial title match'),
      projectKey: z.string().optional().describe('Project key like "WORK"'),
      status: z.string().optional().describe('TaskStatus IRI'),
      assigneeIri: z.string().optional().describe('Filter by assignee IRI; "@me" for current user'),
      includeClosed: z.boolean().default(false),
      limit: z.number().int().min(1).max(100).default(25),
    }),
    handler: async (
      client: AxiosInstance,
      args: {
        query?: string;
        projectKey?: string;
        status?: string;
        assigneeIri?: string;
        includeClosed?: boolean;
        limit: number;
      },
    ) => {
      const params: Record<string, string | number> = {
        itemsPerPage: args.limit,
        'order[updatedAt]': 'desc',
      };
      if (args.query) params.title = args.query;
      if (args.status) params.status = args.status;
      if (args.assigneeIri) {
        const iri =
          args.assigneeIri === '@me'
            ? (await client.get('/auth/me')).data['@id']
            : args.assigneeIri;
        params['assignedPrincipals.principalId'] = iri.split('/').pop() ?? '';
      }
      if (args.projectKey) {
        const projectIri = await resolveProjectIri(client, args.projectKey);
        params.project = projectIri;
      }
      if (!args.includeClosed) params['exists[closedOn]'] = 'false';

      const { data } = await client.get('/tasks', { params });
      const rows = (data['hydra:member'] ?? data.member ?? []).map(summariseTask);
      return { tasks: rows, total: data['hydra:totalItems'] ?? rows.length };
    },
  },

  get: {
    description: 'Fetch a single task by UUID, IRI, or identifier (e.g. "WORK-123").',
    inputSchema: z.object({
      task: z.string().describe('Task UUID, IRI, or human identifier'),
    }),
    handler: async (client: AxiosInstance, args: { task: string }) => {
      const iri = await resolveTaskIri(client, args.task);
      const { data } = await client.get(iri);
      return summariseTask(data);
    },
  },

  create: {
    description: 'Create a new task. Project is optional (private task without project).',
    inputSchema: z.object({
      title: z.string().min(1),
      projectKey: z.string().optional(),
      description: z.string().optional(),
      priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'),
      dueOn: z.string().optional().describe('ISO date YYYY-MM-DD'),
      assigneeIris: z.array(z.string()).optional(),
      tagIris: z.array(z.string()).optional(),
      parentTask: z.string().optional().describe('Task UUID/identifier for subtask creation'),
    }),
    handler: async (
      client: AxiosInstance,
      args: {
        title: string;
        projectKey?: string;
        description?: string;
        priority?: 'low' | 'normal' | 'high' | 'urgent';
        dueOn?: string;
        assigneeIris?: string[];
        tagIris?: string[];
        parentTask?: string;
      },
    ) => {
      const payload: Record<string, unknown> = {
        title: args.title,
        priority: args.priority ?? 'normal',
      };

      let projectKey = 'TASK';
      if (args.projectKey) {
        payload.project = await resolveProjectIri(client, args.projectKey);
        projectKey = args.projectKey.toUpperCase();
      } else if (args.parentTask) {
        const parentIri = await resolveTaskIri(client, args.parentTask);
        const parent = (await client.get(parentIri)).data;
        payload.parent = parentIri;
        if (parent.project) payload.project = parent.project;
        projectKey = (parent.identifier as string).split('-')[0] ?? 'TASK';
      }

      // Identifier auto-mint (the API requires a client-supplied identifier;
      // it doesn't generate one). Use 32 bits of CSPRNG entropy — the old
      // Math.random() over ~61k values (0x1000–0xFFFF) hit birthday collisions
      // after a few hundred tasks/project, failing the create on the unique
      // constraint. 8 hex + "KEY-" stays within the 24-char identifier column.
      const suffix = randomBytes(4).toString('hex');
      payload.identifier = `${projectKey}-${suffix}`;

      if (args.description) payload.description = args.description;
      if (args.dueOn) payload.dueOn = args.dueOn;
      if (args.tagIris?.length) payload.tags = args.tagIris;

      // Status is required by the API — pick the default for the workspace
      // (the lowest-position non-completed status).
      const { data: statuses } = await client.get('/task_statuses', {
        params: { 'order[position]': 'asc', itemsPerPage: 50 },
      });
      const statusList = statuses['hydra:member'] ?? statuses.member ?? [];
      const defaultStatus =
        statusList.find((s: any) => s.isDefault) ?? statusList.find((s: any) => !s.isCompleted) ?? statusList[0];
      if (!defaultStatus) throw new Error('Workspace has no task statuses configured.');
      payload.status = defaultStatus['@id'];

      const { data } = await client.post('/tasks', payload);

      // Assignees go through dedicated endpoints — POST one at a time.
      if (args.assigneeIris?.length) {
        for (const userIri of args.assigneeIris) {
          await client.post('/task_assignees', {
            task: data['@id'],
            principalType: 'user',
            principalId: userIri.split('/').pop(),
          });
        }
      }

      return summariseTask(data);
    },
  },

  update: {
    description:
      'Update task fields. Pass only the fields to change. Set status to a TaskStatus IRI ' +
      'to move the task on the board (PATCHing status is how Drag-and-Drop persists too).',
    inputSchema: z.object({
      task: z.string(),
      title: z.string().optional(),
      description: z.string().optional(),
      priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(),
      statusIri: z.string().optional(),
      dueOn: z.string().nullable().optional(),
      startOn: z.string().nullable().optional(),
      isPrio: z.boolean().optional(),
      tagIris: z.array(z.string()).optional(),
    }),
    handler: async (client: AxiosInstance, args: any) => {
      const iri = await resolveTaskIri(client, args.task);
      const body: Record<string, unknown> = {};
      if ('title' in args && args.title !== undefined) body.title = args.title;
      if ('description' in args && args.description !== undefined) body.description = args.description;
      if ('priority' in args && args.priority !== undefined) body.priority = args.priority;
      if ('statusIri' in args && args.statusIri !== undefined) body.status = args.statusIri;
      if ('dueOn' in args) body.dueOn = args.dueOn;
      if ('startOn' in args) body.startOn = args.startOn;
      if ('isPrio' in args && args.isPrio !== undefined) body.isPrio = args.isPrio;
      if ('tagIris' in args && args.tagIris !== undefined) body.tags = args.tagIris;
      const data = await mergePatch<Record<string, unknown>>(client, iri, body);
      return summariseTask(data);
    },
  },

  complete: {
    description: 'Mark a task as done — finds the workspace\'s first completed TaskStatus and assigns it.',
    inputSchema: z.object({
      task: z.string(),
    }),
    handler: async (client: AxiosInstance, args: { task: string }) => {
      const iri = await resolveTaskIri(client, args.task);
      const { data: statuses } = await client.get('/task_statuses', {
        params: { isCompleted: true, itemsPerPage: 5 },
      });
      const list = statuses['hydra:member'] ?? statuses.member ?? [];
      const completed = list[0];
      if (!completed) throw new Error('No completed-status defined in this workspace.');
      const data = await mergePatch<Record<string, unknown>>(client, iri, {
        status: completed['@id'],
      });
      return summariseTask(data);
    },
  },

  addDependency: {
    description:
      'Add a dependency between two tasks. type defaults to finish_to_start (classic blocker).',
    inputSchema: z.object({
      predecessor: z.string().describe('Task UUID/IRI/identifier'),
      successor: z.string().describe('Task UUID/IRI/identifier'),
      type: z.enum(['finish_to_start', 'start_to_start', 'finish_to_finish', 'start_to_finish']).default('finish_to_start'),
      lagMinutes: z.number().int().default(0),
    }),
    handler: async (
      client: AxiosInstance,
      args: {
        predecessor: string;
        successor: string;
        type: 'finish_to_start' | 'start_to_start' | 'finish_to_finish' | 'start_to_finish';
        lagMinutes: number;
      },
    ) => {
      const predIri = await resolveTaskIri(client, args.predecessor);
      const succIri = await resolveTaskIri(client, args.successor);
      const { data } = await client.post('/task_dependencies', {
        predecessor: predIri,
        successor: succIri,
        type: args.type,
        lagMinutes: args.lagMinutes,
      });
      return { id: data.id, predecessor: predIri, successor: succIri, type: args.type };
    },
  },
};
