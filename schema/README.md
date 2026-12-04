# Frozen snapshot schema v2

This is the API/Agent contract, not the browser's internal localStorage envelope.

## Snapshot

```text
{
  schemaVersion: 2,
  revision: integer >= 0,       // server-owned optimistic concurrency
  updatedAt: epoch ms,          // server-owned
  initialized: boolean,
  tasks: Task[],
  zones: Zone[],
  scheduleBlocks: ScheduleBlock[],
  courseSessions: CourseSession[]
}
```

## Zone (color family, group, or project)

| Field | Type | Rule |
|---|---|---|
| `id` | string | stable, `[A-Za-z0-9][A-Za-z0-9_-]{0,79}` |
| `name` | string | 1–80 chars |
| `parentId` | string \| null | null = top level; a child's parent must be top-level (max depth 2) |
| `color` | string | `#RRGGBB` |
| `order` | number | ascending within siblings |

A top-level zone with children is a **group**; a zone without children is a **project**.
`other` is the fallback project id and must not be deleted.

## Task (subtask)

| Field | Type | Rule |
|---|---|---|
| `id` | string | stable, unique |
| `zoneId` | string | must reference an existing zone |
| `title` | string | 1–200 chars |
| `done` | boolean | |
| `note` | string | max 4000 chars |
| `order` | number | ascending within the project |
| `createdAt`, `updatedAt` | number | epoch milliseconds |

Tasks no longer contain dates. A task with no schedule block is **未安排**.
The DDL is **derived**: the last date among the task's schedule blocks; it is not stored.

## ScheduleBlock

| Field | Type | Rule |
|---|---|---|
| `id` | string | stable, unique |
| `taskId` | string | must reference an existing task |
| `date` | string | `YYYY-MM-DD` |
| `startPeriod`, `endPeriod` | integer | 1–12; end >= start |

One task may have multiple blocks on different dates or periods.
Periods are 1–4 morning, 5–8 afternoon, 9–12 evening.

## CourseSession

A course is stored as independent occurrences, not a recurring course series.

| Field | Type | Rule |
|---|---|---|
| `id` | string | stable, unique |
| `name` | string | 1–120 chars |
| `teacher` | string | max 120 chars |
| `location` | string | max 120 chars |
| `note` | string | max 4000 chars |
| `date` | string | `YYYY-MM-DD` |
| `startPeriod`, `endPeriod` | integer | 1–12; end >= start |
| `createdAt`, `updatedAt` | number | epoch milliseconds |

Course sessions are not tasks and do not enter the backlog. Overlap with tasks is allowed.
Bulk course changes are performed by an Agent through the course-session API.

## Invariants

- Zone, task, schedule-block and course-session ids are unique.
- No zone cycles; max zone depth is 2 (top → project).
- Tasks may reference a group only for legacy "直属" rows; new tasks should use a leaf project.
- A schedule block must reference an existing task.
- Unknown fields are rejected. Adding a field requires `schemaVersion: 3`.

The canonical runtime validator is `schema/validate.mjs`; `schema/gantt.schema.json` mirrors it for tooling.

## v1 → v2 migration

The server migrates a v1 snapshot on read/setup:

- removes `startDate/startPart/endDate/endPart` from tasks;
- creates one or more `ScheduleBlock`s per task for each day in its old range;
- maps 早/中/晚 to periods 1–4 / 5–8 / 9–12;
- adds an empty `courseSessions` array.

The original v1 data should be backed up before migration.

For the Dec 2026 reset, the server migration uses `cutoffDate=2026-12-01` and
`unscheduleAll=true`:

- v1 tasks whose `endDate` is before 2026-12-01 are dropped;
- remaining tasks are kept but all inherited schedule blocks are removed, so
  they start in the backlog;
- no course sessions are created from v1 data.

The cutoff can be overridden with `GANTT_LEGACY_CUTOFF`; set
`GANTT_LEGACY_UNSCHEDULE=0` to keep the old block generation behavior.
