import { z } from 'zod';
import type { AxiosInstance } from 'axios';

export const meTools = {
  whoami: {
    description: 'Return the current authenticated user (the holder of the API token).',
    inputSchema: z.object({}),
    handler: async (client: AxiosInstance) => {
      const { data } = await client.get('/auth/me');
      return {
        id: data.id,
        email: data.email,
        fullName: data.fullName,
        workspaces: data.workspaces ?? [],
      };
    },
  },

  myAssignedTasks: {
    description:
      'List tasks assigned to the current user, filtered by status (default: open). ' +
      'Useful first-thing-in-the-morning query.',
    inputSchema: z.object({
      includeClosed: z.boolean().default(false),
      dueOnly: z.boolean().default(false).describe('Limit to tasks with a dueOn'),
      limit: z.number().int().min(1).max(100).default(25),
    }),
    handler: async (
      client: AxiosInstance,
      args: { includeClosed: boolean; dueOnly: boolean; limit: number },
    ) => {
      const me = (await client.get('/auth/me')).data;
      const params: Record<string, string | number> = {
        itemsPerPage: args.limit,
        'order[dueOn]': 'asc',
        'assignedPrincipals.principalId': me.id,
      };
      if (!args.includeClosed) params['exists[closedOn]'] = 'false';
      if (args.dueOnly) params['exists[dueOn]'] = 'true';
      const { data } = await client.get('/tasks', { params });
      const rows = (data['hydra:member'] ?? data.member ?? []).map((t: any) => ({
        id: t.id,
        identifier: t.identifier,
        title: t.title,
        priority: t.priority,
        dueOn: t.dueOn,
        project: t.project,
        status: t.status,
        isPrio: t.isPrio,
      }));
      return { tasks: rows, total: data['hydra:totalItems'] ?? rows.length };
    },
  },
};
