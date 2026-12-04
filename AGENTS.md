# 三线 Gantt — Agent instructions

This file is the short contract for agents (including DSH) working on the Gantt tool.

Detailed course-import, widget and error-handling guide: `agent/HANDBOOK.md`.

## Read this first

- Project root: `gantt-v1/`.
- Data contract: `schema/gantt.schema.json`, **schema v2**. Canonical validator: `schema/validate.mjs`.
- **Never edit `data/state.json` or `app.db` directly.** The server owns the snapshot; use the API/CLI.
- **Never reset, wipe, or re-seed production data** unless the user explicitly asks and confirms twice.
- **Never print or commit agent tokens, cookies, passwords, or `.env`.**
- Do not change `schema/`, `server/`, or `src/` when the task is only data changes.
- Unknown fields are rejected. Adding a field requires `schemaVersion: 3`.

## Access

Each account has one workspace; each workspace has its own agent token.

```bash
cd gantt-v1
export GANTT_URL="https://sanchine.xyz"
export GANTT_TOKEN="gantt_..."      # workspace token, not a login password
node agent/gantt.mjs state
```

- Create/revoke the token in **账户与同步 → Agent token**.
- The CLI auto-loads `.env` (project root or `agent/.env`); `.env` is gitignored.
- Tokens cannot access admin routes or another workspace.
- Never write without a revision check. HTTP 409 / CLI exit 3 means re-read, then re-apply.

## Daily workflow

1. `state` and `validate` to confirm revision and schema.
2. `projects` / `tasks` to find the exact project/task.
3. Write with `--dry-run --json` first.
4. Show a short plan: project, title, date/periods, count.
5. Only after the user asks, run without `--dry-run`.
6. Report new revision and ids; do not dump the whole state.

## Commands

```bash
node agent/gantt.mjs state
node agent/gantt.mjs projects
node agent/gantt.mjs tasks --project 英语四级 --from 2026-10-20 --to 2026-10-27
node agent/gantt.mjs tasks --todo --json

# Create an unscheduled task
node agent/gantt.mjs add-task --project 英语四级 --title "听力一套" --note "真题"

# Add a schedule block (1–12 periods/day)
node agent/gantt.mjs schedule --id <id> --date 2026-10-22 --period 9-10

# Move a task to another project (schedule blocks unchanged)
node agent/gantt.mjs update-task --id <id> --project 英语六级
node agent/gantt.mjs unschedule --id <id>
node agent/gantt.mjs done --id <id>
node agent/gantt.mjs done --id <id> --undo

node agent/gantt.mjs add-project --name "英语六级" --parent "学习" --color "#C2410C"
node agent/gantt.mjs update-project --id <id> --name "英语六级" --color "#DC2626"

node agent/gantt.mjs delete-task --id <id> --dry-run
node agent/gantt.mjs delete-task --id <id> --yes
node agent/gantt.mjs delete-project --id <id> --dry-run
node agent/gantt.mjs delete-project --id <id> --yes   # deletes its tasks + blocks too
```

Periods: 1–4 morning, 5–8 afternoon, 9–12 evening. Dates are `YYYY-MM-DD`.
DDL is **derived** from the last schedule block; it is not a task field.

## Course sessions (AI bulk import)

Courses are standalone `CourseSession` records, not recurring series and not tasks.
Every occurrence can be changed/deleted independently. Overlap with tasks is allowed.
The tool has no built-in Excel/screenshot importer; an Agent parses the source and uses the API.

```bash
node agent/gantt.mjs courses --from 2026-09-01 --to 2027-01-15 --json
node agent/gantt.mjs import-courses --file semester.json \
  --from 2026-09-01 --to 2027-01-15 --dry-run
```

Import file: `{ "sessions": [ { name, teacher, location, note, date, startPeriod, endPeriod } ] }`.
Default mode `replace-range`; use `upsert` for targeted changes. Always dry-run first.
Bulk endpoint: `POST /api/course-sessions/bulk` with `baseRevision`, `mode`, `from`, `to`, `sessions`, `dryRun`.

## Data rules

- Top-level zone with children = group; without children = project.
- Tasks attach to a project; a group is not a project.
- `other` (「其他」) is the fallback project; never delete it.
- Task ids, block ids, course-session ids are opaque and stable.
- Names 1–80; task titles 1–200; course names 1–120; notes ≤4000.
- Max 2 zone levels (top → project).
- `order` is numeric; use increments of 10.

## What the CLI does not do

- It does not change browser view state (week/fortnight/month, scroll, hidden zones).
- It does not create users/workspaces; invites are created by the admin.
- It cannot move a project to a different parent.
- It cannot create course sessions from screenshots; an Agent must parse them first.

## Failure handling

| Exit | Meaning |
|---|---|
| 1 | usage / not found / network / unexpected |
| 2 | unauthorized token |
| 3 | revision conflict; re-read before retrying |
| 4 | schema validation failure; do not write |

If `validate` fails, stop and report the exact errors. Do not "fix" data by deleting rows.

## Production safety

- Live data may be real. Read-only commands are safe.
- Do not run mutation tests against the live URL; ask for a separate workspace/token.
- Never print/paste tokens in task notes, chat, or public repos.
- Backups live on the server; do not delete them.
