# worktide-mcp

MCP server that exposes the Worktide API as tools for Claude Code,
Claude Desktop, and any other MCP-aware client.

## Install

```bash
pnpm install
pnpm build
```

## Configure

Create a Personal Access Token in Worktide under
`/settings/access-tokens`. Then add an entry to your MCP config:

```jsonc
// ~/.config/claude/mcp.json  (or wherever your client looks)
{
  "mcpServers": {
    "worktide": {
      "command": "node",
      "args": ["/absolute/path/to/worktide-mcp/dist/index.js"],
      "env": {
        "WORKTIDE_API_URL": "https://api.worktide.example.com/v1",
        "WORKTIDE_API_TOKEN": "wtpat_...",
        "WORKTIDE_WORKSPACE_ID": "019ec84e-42aa-..."
      }
    }
  }
}
```

`WORKTIDE_WORKSPACE_ID` is optional — without it, Worktide picks the
user's first workspace membership. Set it explicitly when the PAT
holder belongs to multiple workspaces.

## Available tools

| Domain | Tool | Description |
|---|---|---|
| **Tasks** | `tasks.search` | Title-partial + status / project / assignee / closed filters |
| | `tasks.get` | Fetch by UUID, IRI, or identifier (`WORK-123`) |
| | `tasks.create` | New task or subtask, optional project + tags + assignees |
| | `tasks.update` | Partial update — title, description, priority, status, dates, tags |
| | `tasks.complete` | Move to first completed-status |
| | `tasks.addDependency` | 4 PM dependency types + lag in minutes |
| **Projects** | `projects.list` | Active workspace, archived-aware |
| | `projects.get` | By UUID or key |
| | `projects.board` | Columns + tasks for kanban consumption |
| | `projects.create` | New project with auto-default status |
| | `projects.archive` | Soft-archive (reversible) |
| **Time** | `time.runningTimer` | Current open timer (if any) |
| | `time.start` | Start a new timer |
| | `time.stop` | Stop the running timer → persists a TimeEntry |
| | `time.log` | Retro-actively log a closed time entry |
| | `time.report` | Aggregate report by user / project / task / typeOfWork |
| **Me** | `me.whoami` | Current authenticated user |
| | `me.myAssignedTasks` | Open tasks assigned to me — daily-driver query |

## Identifier conventions

Most tools accept any of these for task or project references:

- UUID: `019ec84e-4b22-7e89-bb7a-61cbba8fe738`
- IRI: `/v1/tasks/019ec84e-4b22-7e89-bb7a-61cbba8fe738`
- Human identifier: `WORK-123` (tasks) or `WORK` (projects)

The server resolves whichever you pass.

## Development

```bash
pnpm dev                # tsx with hot-reload of changes
pnpm build              # emit dist/index.js
```

To test a single tool without hooking up Claude, write a small ad-hoc
runner — `tsx src/dev-runner.ts` — that imports `buildClient` + the
tool function directly and prints the result.

## Roadmap

- CRM tools (`customers.search`, `contacts.find`)
- Comment tools
- Wiki / Document tools
- HTTP+SSE transport for remote deploy
