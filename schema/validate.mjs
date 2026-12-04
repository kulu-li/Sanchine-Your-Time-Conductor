// Canonical runtime validator for the Gantt snapshot schema (v2).
// Keep this file dependency-free: the server, frontend and agent CLI import it.

export const SCHEMA_VERSION = 2;
export const PARTS = ["早", "中", "晚"];
export const PART_LABELS = { 0: "早", 1: "中", 2: "晚" };
export const PERIODS_PER_DAY = 12;
export const PART_PERIODS = [
  [1, 4],
  [5, 8],
  [9, 12],
];

const TASK_KEYS = new Set([
  "id",
  "zoneId",
  "title",
  "done",
  "note",
  "order",
  "createdAt",
  "updatedAt",
]);

const BLOCK_KEYS = new Set([
  "id",
  "taskId",
  "date",
  "startPeriod",
  "endPeriod",
]);

const COURSE_KEYS = new Set([
  "id",
  "name",
  "teacher",
  "location",
  "note",
  "date",
  "startPeriod",
  "endPeriod",
  "createdAt",
  "updatedAt",
]);

const ZONE_KEYS = new Set(["id", "name", "parentId", "color", "order"]);

const SNAPSHOT_KEYS = new Set([
  "schemaVersion",
  "revision",
  "updatedAt",
  "initialized",
  "tasks",
  "zones",
  "scheduleBlocks",
  "courseSessions",
]);

const LEGACY_TASK_KEYS = new Set([
  ...TASK_KEYS,
  "startDate",
  "startPart",
  "endDate",
  "endPart",
]);

const LEGACY_SNAPSHOT_KEYS = new Set([
  "schemaVersion",
  "revision",
  "updatedAt",
  "initialized",
  "tasks",
  "zones",
]);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

export function isValidDate(value) {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function slotOf(date, part) {
  return Math.floor(Date.parse(`${date}T00:00:00Z`) / 86400000) * 3 + part;
}

export function slotToDatePart(slot) {
  const day = Math.floor(slot / 3);
  const part = ((slot % 3) + 3) % 3;
  const date = new Date(Date.UTC(1970, 0, 1) + day * 86400000)
    .toISOString()
    .slice(0, 10);
  return { date, part };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function checkKeys(object, allowed, path, errors) {
  for (const key of Object.keys(object)) {
    if (!allowed.has(key)) errors.push(`${path}.${key}: unknown field`);
  }
}

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function validateZones(zones, errors) {
  if (!Array.isArray(zones)) {
    errors.push("zones: expected array");
    return new Map();
  }
  if (zones.length > 600) errors.push("zones: max 600");
  const zonesById = new Map();
  const zoneIds = new Set();

  zones.forEach((zone, index) => {
    const path = `zones[${index}]`;
    if (!isPlainObject(zone)) {
      errors.push(`${path}: expected object`);
      return;
    }
    checkKeys(zone, ZONE_KEYS, path, errors);
    if (typeof zone.id !== "string" || !ID_RE.test(zone.id)) {
      errors.push(`${path}.id: expected id matching ${ID_RE}`);
    } else if (zoneIds.has(zone.id)) {
      errors.push(`${path}.id: duplicate zone id ${zone.id}`);
    } else {
      zoneIds.add(zone.id);
    }
    if (typeof zone.name !== "string" || !zone.name.trim()) {
      errors.push(`${path}.name: expected non-empty string`);
    } else if (zone.name.length > 80) {
      errors.push(`${path}.name: max length is 80`);
    }
    if (zone.parentId !== null && typeof zone.parentId !== "string") {
      errors.push(`${path}.parentId: expected string or null`);
    }
    if (typeof zone.color !== "string" || !COLOR_RE.test(zone.color)) {
      errors.push(`${path}.color: expected #RRGGBB`);
    }
    if (!finiteNumber(zone.order)) {
      errors.push(`${path}.order: expected number`);
    }
  });

  for (const zone of zones) {
    if (isPlainObject(zone) && typeof zone.id === "string") {
      zonesById.set(zone.id, zone);
    }
  }
  for (const zone of zones) {
    if (!isPlainObject(zone) || typeof zone.parentId !== "string") continue;
    const parent = zonesById.get(zone.parentId);
    if (!parent) {
      errors.push(`zone ${zone.id}: parent ${zone.parentId} does not exist`);
    } else if (parent.parentId !== null) {
      errors.push(`zone ${zone.id}: parent must be a top-level zone (max depth 2)`);
    }
  }
  return zonesById;
}

function validateTasks(tasks, zonesById, errors, legacy = false) {
  if (!Array.isArray(tasks)) {
    errors.push("tasks: expected array");
    return new Set();
  }
  if (tasks.length > 5000) errors.push("tasks: max 5000");
  const taskIds = new Set();
  tasks.forEach((task, index) => {
    const path = `tasks[${index}]`;
    if (!isPlainObject(task)) {
      errors.push(`${path}: expected object`);
      return;
    }
    checkKeys(task, legacy ? LEGACY_TASK_KEYS : TASK_KEYS, path, errors);
    if (typeof task.id !== "string" || !ID_RE.test(task.id)) {
      errors.push(`${path}.id: expected id matching ${ID_RE}`);
    } else if (taskIds.has(task.id)) {
      errors.push(`${path}.id: duplicate task id ${task.id}`);
    } else {
      taskIds.add(task.id);
    }
    if (typeof task.zoneId !== "string" || !zonesById.has(task.zoneId)) {
      errors.push(`${path}.zoneId: unknown zone ${String(task.zoneId)}`);
    }
    if (typeof task.title !== "string" || !task.title.trim()) {
      errors.push(`${path}.title: expected non-empty string`);
    } else if (task.title.length > 200) {
      errors.push(`${path}.title: max length is 200`);
    }
    if (typeof task.done !== "boolean") {
      errors.push(`${path}.done: expected boolean`);
    }
    if (typeof task.note !== "string") {
      errors.push(`${path}.note: expected string`);
    } else if (task.note.length > 4000) {
      errors.push(`${path}.note: max length is 4000`);
    }
    if (!finiteNumber(task.order)) {
      errors.push(`${path}.order: expected number`);
    }
    if (!finiteNumber(task.createdAt)) {
      errors.push(`${path}.createdAt: expected epoch milliseconds`);
    }
    if (!finiteNumber(task.updatedAt)) {
      errors.push(`${path}.updatedAt: expected epoch milliseconds`);
    }
    if (legacy) {
      if (!isValidDate(task.startDate)) {
        errors.push(`${path}.startDate: expected YYYY-MM-DD`);
      }
      if (!isValidDate(task.endDate)) {
        errors.push(`${path}.endDate: expected YYYY-MM-DD`);
      }
      if (![0, 1, 2].includes(task.startPart)) {
        errors.push(`${path}.startPart: expected 0, 1 or 2`);
      }
      if (![0, 1, 2].includes(task.endPart)) {
        errors.push(`${path}.endPart: expected 0, 1 or 2`);
      }
      if (isValidDate(task.startDate) && isValidDate(task.endDate)) {
        if ([0, 1, 2].includes(task.startPart) && [0, 1, 2].includes(task.endPart)) {
          if (slotOf(task.endDate, task.endPart) < slotOf(task.startDate, task.startPart)) {
            errors.push(`${path}: end is before start`);
          }
        }
      }
    }
  });
  return taskIds;
}

function validateBlocks(blocks, taskIds, errors) {
  if (!Array.isArray(blocks)) {
    errors.push("scheduleBlocks: expected array");
    return;
  }
  if (blocks.length > 20000) errors.push("scheduleBlocks: max 20000");
  const blockIds = new Set();
  blocks.forEach((block, index) => {
    const path = `scheduleBlocks[${index}]`;
    if (!isPlainObject(block)) {
      errors.push(`${path}: expected object`);
      return;
    }
    checkKeys(block, BLOCK_KEYS, path, errors);
    if (typeof block.id !== "string" || !ID_RE.test(block.id)) {
      errors.push(`${path}.id: expected id matching ${ID_RE}`);
    } else if (blockIds.has(block.id)) {
      errors.push(`${path}.id: duplicate block id ${block.id}`);
    } else {
      blockIds.add(block.id);
    }
    if (typeof block.taskId !== "string" || !taskIds.has(block.taskId)) {
      errors.push(`${path}.taskId: unknown task ${String(block.taskId)}`);
    }
    if (!isValidDate(block.date)) {
      errors.push(`${path}.date: expected YYYY-MM-DD`);
    }
    if (
      !Number.isInteger(block.startPeriod) ||
      block.startPeriod < 1 ||
      block.startPeriod > PERIODS_PER_DAY
    ) {
      errors.push(`${path}.startPeriod: expected integer 1–12`);
    }
    if (
      !Number.isInteger(block.endPeriod) ||
      block.endPeriod < 1 ||
      block.endPeriod > PERIODS_PER_DAY
    ) {
      errors.push(`${path}.endPeriod: expected integer 1–12`);
    }
    if (
      Number.isInteger(block.startPeriod) &&
      Number.isInteger(block.endPeriod) &&
      block.endPeriod < block.startPeriod
    ) {
      errors.push(`${path}: endPeriod is before startPeriod`);
    }
  });
}

function validateCourses(courses, errors) {
  if (!Array.isArray(courses)) {
    errors.push("courseSessions: expected array");
    return;
  }
  if (courses.length > 5000) errors.push("courseSessions: max 5000");
  const ids = new Set();
  courses.forEach((course, index) => {
    const path = `courseSessions[${index}]`;
    if (!isPlainObject(course)) {
      errors.push(`${path}: expected object`);
      return;
    }
    checkKeys(course, COURSE_KEYS, path, errors);
    if (typeof course.id !== "string" || !ID_RE.test(course.id)) {
      errors.push(`${path}.id: expected id matching ${ID_RE}`);
    } else if (ids.has(course.id)) {
      errors.push(`${path}.id: duplicate course id ${course.id}`);
    } else {
      ids.add(course.id);
    }
    if (typeof course.name !== "string" || !course.name.trim()) {
      errors.push(`${path}.name: expected non-empty string`);
    } else if (course.name.length > 120) {
      errors.push(`${path}.name: max length is 120`);
    }
    if (typeof course.teacher !== "string") {
      errors.push(`${path}.teacher: expected string`);
    } else if (course.teacher.length > 120) {
      errors.push(`${path}.teacher: max length is 120`);
    }
    if (typeof course.location !== "string") {
      errors.push(`${path}.location: expected string`);
    } else if (course.location.length > 120) {
      errors.push(`${path}.location: max length is 120`);
    }
    if (typeof course.note !== "string") {
      errors.push(`${path}.note: expected string`);
    } else if (course.note.length > 4000) {
      errors.push(`${path}.note: max length is 4000`);
    }
    if (!isValidDate(course.date)) {
      errors.push(`${path}.date: expected YYYY-MM-DD`);
    }
    if (
      !Number.isInteger(course.startPeriod) ||
      course.startPeriod < 1 ||
      course.startPeriod > PERIODS_PER_DAY
    ) {
      errors.push(`${path}.startPeriod: expected integer 1–12`);
    }
    if (
      !Number.isInteger(course.endPeriod) ||
      course.endPeriod < 1 ||
      course.endPeriod > PERIODS_PER_DAY
    ) {
      errors.push(`${path}.endPeriod: expected integer 1–12`);
    }
    if (
      Number.isInteger(course.startPeriod) &&
      Number.isInteger(course.endPeriod) &&
      course.endPeriod < course.startPeriod
    ) {
      errors.push(`${path}: endPeriod is before startPeriod`);
    }
    if (!finiteNumber(course.createdAt)) {
      errors.push(`${path}.createdAt: expected epoch milliseconds`);
    }
    if (!finiteNumber(course.updatedAt)) {
      errors.push(`${path}.updatedAt: expected epoch milliseconds`);
    }
  });
}

/** Validate v2 tasks, zones, schedule blocks and course sessions. */
export function validateData(tasks, zones, scheduleBlocks = [], courseSessions = []) {
  const errors = [];
  const zonesById = validateZones(zones, errors);
  const taskIds = validateTasks(tasks, zonesById, errors);
  validateBlocks(scheduleBlocks, taskIds, errors);
  validateCourses(courseSessions, errors);
  return { ok: errors.length === 0, errors };
}

/** Validate a v2 snapshot. */
export function validateSnapshot(snapshot) {
  const errors = [];
  if (!isPlainObject(snapshot)) {
    return { ok: false, errors: ["snapshot: expected object"] };
  }
  checkKeys(snapshot, SNAPSHOT_KEYS, "snapshot", errors);
  if (snapshot.schemaVersion !== SCHEMA_VERSION) {
    errors.push(`schemaVersion: expected ${SCHEMA_VERSION}`);
  }
  if (!Number.isInteger(snapshot.revision) || snapshot.revision < 0) {
    errors.push("revision: expected integer >= 0");
  }
  if (!finiteNumber(snapshot.updatedAt) || snapshot.updatedAt < 0) {
    errors.push("updatedAt: expected epoch milliseconds");
  }
  if (typeof snapshot.initialized !== "boolean") {
    errors.push("initialized: expected boolean");
  }
  const data = validateData(
    snapshot.tasks,
    snapshot.zones,
    snapshot.scheduleBlocks,
    snapshot.courseSessions,
  );
  errors.push(...data.errors);
  return { ok: errors.length === 0, errors };
}

/** Validate the old v1 shape for migration only. */
export function validateLegacyData(tasks, zones) {
  const errors = [];
  const zonesById = validateZones(zones, errors);
  validateTasks(tasks, zonesById, errors, true);
  return { ok: errors.length === 0, errors };
}

/** Validate a v1 snapshot for migration only. */
export function validateLegacySnapshot(snapshot) {
  const errors = [];
  if (!isPlainObject(snapshot)) {
    return { ok: false, errors: ["snapshot: expected object"] };
  }
  checkKeys(snapshot, LEGACY_SNAPSHOT_KEYS, "snapshot", errors);
  if (snapshot.schemaVersion !== undefined && snapshot.schemaVersion !== 1) {
    errors.push("schemaVersion: expected 1");
  }
  if (!Number.isInteger(snapshot.revision) || snapshot.revision < 0) {
    errors.push("revision: expected integer >= 0");
  }
  if (!finiteNumber(snapshot.updatedAt) || snapshot.updatedAt < 0) {
    errors.push("updatedAt: expected epoch milliseconds");
  }
  if (typeof snapshot.initialized !== "boolean") {
    errors.push("initialized: expected boolean");
  }
  const data = validateLegacyData(snapshot.tasks, snapshot.zones);
  errors.push(...data.errors);
  return { ok: errors.length === 0, errors };
}

function addDaysISO(dateISO, n) {
  const date = new Date(`${dateISO}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}

/**
 * Convert a validated v1 snapshot to v2.
 *
 * By default the old date ranges become schedule blocks. The server can pass
 * a cutoff + unscheduleAll policy for a clean migration (used for the Dec 2026
 * reset): old tasks ending before the cutoff are dropped, and all remaining
 * tasks start in the backlog with no schedule blocks.
 */
export function migrateLegacySnapshot(snapshot, options = {}) {
  const { cutoffDate = null, unscheduleAll = false } = options;
  const scheduleBlocks = [];
  const tasks = [];

  for (const task of snapshot.tasks) {
    const { startDate, startPart, endDate, endPart, ...rest } = task;
    if (cutoffDate && endDate < cutoffDate) continue;
    tasks.push(rest);
    if (unscheduleAll) continue;

    let date = startDate;
    let guard = 0;
    while (date <= endDate && guard < 4000) {
      const startPeriod = date === startDate ? PART_PERIODS[startPart][0] : 1;
      const endPeriod = date === endDate ? PART_PERIODS[endPart][1] : PERIODS_PER_DAY;
      if (startPeriod <= endPeriod) {
        scheduleBlocks.push({
          id: `blk-${task.id.slice(0, 40)}-${date.replaceAll("-", "")}-${startPeriod}-${endPeriod}`,
          taskId: task.id,
          date,
          startPeriod,
          endPeriod,
        });
      }
      date = addDaysISO(date, 1);
      guard += 1;
    }
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    revision: snapshot.revision,
    updatedAt: snapshot.updatedAt,
    initialized: snapshot.initialized,
    tasks,
    zones: snapshot.zones,
    scheduleBlocks,
    courseSessions: [],
  };
}

/** DDL is derived from the last scheduled block, not stored separately. */
export function taskDeadline(taskId, scheduleBlocks) {
  let deadline = null;
  for (const block of scheduleBlocks) {
    if (block.taskId === taskId && (!deadline || block.date > deadline)) {
      deadline = block.date;
    }
  }
  return deadline;
}
