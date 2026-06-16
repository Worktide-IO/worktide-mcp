#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { z, ZodError } from 'zod';
import type { AxiosInstance } from 'axios';

import { buildClient } from './client.js';
import { taskTools } from './tools/tasks.js';
import { projectTools } from './tools/projects.js';
import { timeTools } from './tools/time.js';
import { meTools } from './tools/me.js';

/**
 * Worktide MCP server.
 *
 * Transport: STDIO (the standard Claude Code / Claude Desktop variant).
 * Set the following in your MCP config (e.g. `~/.config/claude/mcp.json`):
 *
 *   {
 *     "mcpServers": {
 *       "worktide": {
 *         "command": "worktide-mcp",
 *         "env": {
 *           "WORKTIDE_API_URL": "https://api.worktide.example.com/v1",
 *           "WORKTIDE_API_TOKEN": "<personal-access-token>",
 *           "WORKTIDE_WORKSPACE_ID": "<optional-workspace-uuid>"
 *         }
 *       }
 *     }
 *   }
 *
 * Adding a new tool is two lines below: add it to the `TOOLS` table.
 * The handler signature is `(client, args) => result`; schema is a Zod
 * object so the input gets validated before reaching the handler.
 */

type ToolDef = {
  description: string;
  inputSchema: z.ZodObject<any>;
  handler: (client: AxiosInstance, args: any) => Promise<unknown>;
};

// Stable, dotted naming so the LLM-side surface stays predictable.
const TOOLS: Record<string, ToolDef> = {
  // Tasks
  'tasks.search': taskTools.search,
  'tasks.get': taskTools.get,
  'tasks.create': taskTools.create,
  'tasks.update': taskTools.update,
  'tasks.complete': taskTools.complete,
  'tasks.addDependency': taskTools.addDependency,
  // Projects
  'projects.list': projectTools.list,
  'projects.get': projectTools.get,
  'projects.board': projectTools.board,
  'projects.create': projectTools.create,
  'projects.archive': projectTools.archive,
  // Time
  'time.runningTimer': timeTools.runningTimer,
  'time.start': timeTools.start,
  'time.stop': timeTools.stop,
  'time.log': timeTools.log,
  'time.report': timeTools.report,
  // Me
  'me.whoami': meTools.whoami,
  'me.myAssignedTasks': meTools.myAssignedTasks,
};

function zodToJsonSchema(schema: z.ZodObject<any>): Record<string, unknown> {
  // Light-weight Zod → JSON-Schema. Covers the shapes our tools use:
  // string / number / boolean / enum / array / nested object / optional.
  const shape = schema.shape as Record<string, z.ZodTypeAny>;
  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  for (const [key, raw] of Object.entries(shape)) {
    let node: z.ZodTypeAny = raw;
    let isOptional = false;
    let description: string | undefined;
    let defaultValue: unknown;

    // Unwrap optional/default/nullable layers.
    // eslint-disable-next-line no-constant-condition
    while (true) {
      if (node._def.description) description = node._def.description;
      const typeName = node._def.typeName;
      if (typeName === 'ZodOptional') {
        isOptional = true;
        node = node._def.innerType;
      } else if (typeName === 'ZodDefault') {
        defaultValue = node._def.defaultValue();
        node = node._def.innerType;
      } else if (typeName === 'ZodNullable') {
        node = node._def.innerType;
      } else {
        break;
      }
    }

    if (!isOptional && defaultValue === undefined) required.push(key);

    let entry: Record<string, unknown> = {};
    const t = node._def.typeName;
    if (t === 'ZodString') entry = { type: 'string' };
    else if (t === 'ZodNumber') entry = { type: 'number' };
    else if (t === 'ZodBoolean') entry = { type: 'boolean' };
    else if (t === 'ZodEnum') entry = { type: 'string', enum: node._def.values };
    else if (t === 'ZodArray') {
      const inner = node._def.type._def.typeName;
      entry = {
        type: 'array',
        items:
          inner === 'ZodString'
            ? { type: 'string' }
            : inner === 'ZodNumber'
              ? { type: 'number' }
              : { type: 'object' },
      };
    } else if (t === 'ZodObject') entry = zodToJsonSchema(node as z.ZodObject<any>);
    else entry = {};

    if (description) entry.description = description;
    if (defaultValue !== undefined) entry.default = defaultValue;

    properties[key] = entry;
  }

  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
}

async function main() {
  const client = buildClient();

  const server = new Server(
    { name: 'worktide-mcp', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: Object.entries(TOOLS).map(
      ([name, def]): Tool => ({
        name,
        description: def.description,
        inputSchema: zodToJsonSchema(def.inputSchema) as Tool['inputSchema'],
      }),
    ),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const def = TOOLS[req.params.name];
    if (!def) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Unknown tool: ${req.params.name}` }],
      };
    }
    let args: unknown;
    try {
      args = def.inputSchema.parse(req.params.arguments ?? {});
    } catch (e) {
      const issues = e instanceof ZodError ? e.issues : [{ message: String(e) }];
      return {
        isError: true,
        content: [{ type: 'text', text: `Invalid arguments: ${JSON.stringify(issues, null, 2)}` }],
      };
    }
    try {
      const result = await def.handler(client, args);
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return {
        isError: true,
        content: [{ type: 'text', text: message }],
      };
    }
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  // No console output — STDIO transport runs on stdin/stdout and any
  // extra log would corrupt the protocol stream. Errors go to stderr
  // implicitly via Node's default behaviour.
}

main().catch((err) => {
  process.stderr.write(`worktide-mcp fatal: ${err?.message ?? err}\n`);
  process.exit(1);
});
