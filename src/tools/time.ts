import { z } from 'zod';
import type { AxiosInstance } from 'axios';

/**
 * Time-tracking tools. The active timer is a one-row resource at
 * /v1/timers/current — start creates it, stop deletes it + persists a
 * TimeEntry, and log adds a closed-form retro-active entry.
 */

export const timeTools = {
  runningTimer: {
    description: 'Get the user\'s currently running timer (if any).',
    inputSchema: z.object({}),
    handler: async (client: AxiosInstance) => {
      try {
        const { data } = await client.get('/timers/current');
        if (!data || data['@type'] === 'hydra:Error') return { running: false };
        return {
          running: Boolean(data.startedAt && !data.endedAt),
          startedAt: data.startedAt,
          task: data.task,
          project: data.project,
          description: data.description,
        };
      } catch (err) {
        // A 404 is the legitimate "no timer running" answer. Anything else —
        // 401 (revoked/expired PAT), 5xx, a network failure — must surface as a
        // real error, not be silently reported as "no timer" (which would make
        // the client start a duplicate or never learn auth is broken).
        const status = (err as { response?: { status?: number } })?.response?.status;
        if (status === 404) return { running: false };
        throw err;
      }
    },
  },

  start: {
    description:
      'Start a timer. Either taskIri or projectIri is required (taskIri wins if both); a free-text description is optional.',
    inputSchema: z.object({
      taskIri: z.string().optional(),
      projectIri: z.string().optional(),
      description: z.string().optional(),
      isBillable: z.boolean().default(true),
    }),
    handler: async (
      client: AxiosInstance,
      args: { taskIri?: string; projectIri?: string; description?: string; isBillable: boolean },
    ) => {
      const payload: Record<string, unknown> = {
        isBillable: args.isBillable,
        startedAt: new Date().toISOString(),
      };
      if (args.taskIri) payload.task = args.taskIri;
      if (args.projectIri) payload.project = args.projectIri;
      if (args.description) payload.description = args.description;
      if (!args.taskIri && !args.projectIri && !args.description) {
        throw new Error('Provide at least one of: taskIri, projectIri, description.');
      }
      const { data } = await client.post('/timers/start', payload);
      return data;
    },
  },

  stop: {
    description: 'Stop the running timer and turn it into a TimeEntry.',
    inputSchema: z.object({}),
    handler: async (client: AxiosInstance) => {
      const { data } = await client.post('/timers/stop', {});
      return data;
    },
  },

  log: {
    description:
      'Record a time entry retro-actively. Either provide endsAt OR durationMinutes — the other is computed server-side.',
    inputSchema: z.object({
      taskIri: z.string().optional(),
      projectIri: z.string().optional(),
      startsAt: z.string().describe('ISO 8601 datetime'),
      endsAt: z.string().optional(),
      durationMinutes: z.number().int().min(1).optional(),
      description: z.string().optional(),
      isBillable: z.boolean().default(true),
    }),
    handler: async (
      client: AxiosInstance,
      args: {
        taskIri?: string;
        projectIri?: string;
        startsAt: string;
        endsAt?: string;
        durationMinutes?: number;
        description?: string;
        isBillable: boolean;
      },
    ) => {
      if (!args.endsAt && !args.durationMinutes) {
        throw new Error('Provide either endsAt or durationMinutes.');
      }
      const payload: Record<string, unknown> = {
        startsAt: args.startsAt,
        isBillable: args.isBillable,
      };
      if (args.endsAt) payload.endsAt = args.endsAt;
      if (args.durationMinutes !== undefined) payload.durationMinutes = args.durationMinutes;
      if (args.taskIri) payload.task = args.taskIri;
      if (args.projectIri) payload.project = args.projectIri;
      if (args.description) payload.note = args.description;
      const { data } = await client.post('/time_entries', payload);
      return data;
    },
  },

  report: {
    description:
      'Aggregate time-entries in a date range, grouped by user/project/task/typeOfWork. ' +
      'Returns total minutes plus per-group breakdown.',
    inputSchema: z.object({
      from: z.string().describe('ISO 8601 start (inclusive)'),
      to: z.string().describe('ISO 8601 end (exclusive)'),
      groupBy: z.enum(['user', 'project', 'task', 'typeOfWork']).default('user'),
      projectIri: z.string().optional(),
      userIri: z.string().optional(),
    }),
    handler: async (
      client: AxiosInstance,
      args: {
        from: string;
        to: string;
        groupBy: 'user' | 'project' | 'task' | 'typeOfWork';
        projectIri?: string;
        userIri?: string;
      },
    ) => {
      const params: Record<string, string> = {
        from: args.from,
        to: args.to,
        groupBy: args.groupBy,
      };
      if (args.projectIri) params.project = args.projectIri.split('/').pop() ?? '';
      if (args.userIri) params.user = args.userIri.split('/').pop() ?? '';
      const { data } = await client.get('/reports/time', { params });
      return data;
    },
  },
};
