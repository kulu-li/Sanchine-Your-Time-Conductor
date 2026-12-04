#!/usr/bin/env node
/**
 * Sanchine Gantt agent CLI (schema v2).
 * Reads/writes the same snapshot API as the web app. Every write is checked
 * against the current revision, so an agent cannot silently overwrite a newer
 * change.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SCHEMA_VERSION,
  PERIODS_PER_DAY,
  isValidDate,
  taskDeadline,
  validateSnapshot,
} from "../schema/validate.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DEFAULT_URL = "http://127.0.0.1:8787";

function loadDotEnv() {
  const files = [path.join(ROOT, ".env"), path.join(ROOT, "agent", ".env")];
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    let raw = "";
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const line of raw.split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!match) continue;
      const key = match[1];
      let value = match[2];
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = value;
    }
  }
}
loadDotEnv();

class CliError extends Error {
  constructor(code, message, details = null, exitCode = 1) {
    super(message);
    this.code = code;
    this.details = details;
    this.exitCode = exitCode;
  }
}

function fail(code, message, details = null, exitCode = 1) {
  throw new CliError(code, message, details, exitCode);
}

function parseArgv(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (!item.startsWith("--")) {
      args._.push(item);
      continue;
    }
    const raw = item.slice(2);
    const eq = raw.indexOf("=");
    if (eq >= 0) {
      args[raw.slice(0, eq)] = raw.slice(eq + 1);
      continue;
    }
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      args[raw] = next;
      i += 1;
    } else {
      args[raw] = true;
    }
  }
  return args;
}

function boolArg(value) {
  return value === true || value === "true" || value === "1";
}

function requireArg(args, name, label = name) {
  const value = args[name];
  if (typeof value !== "string" || !value.trim()) {
    fail("usage", `缺少 --${name}（${label}）`);
  }
  return value.trim();
}

function optionalString(args, name) {
  return typeof args[name] === "string" ? args[name] : undefined;
}

function parseDateArg(value, label = "date") {
  if (typeof value !== "string" || !isValidDate(value)) {
    fail("usage", `--${label} 需要 YYYY-MM-DD`);
  }
  return value;
}

function parsePeriod(value, label) {
  const period = Number(value);
  if (!Number.isInteger(period) || period < 1 || period > PERIODS_PER_DAY) {
    fail("usage", `--${label} 需要 1–12 的整数`);
  }
  return period;
}

function parsePeriodRange(args) {
  const range = optionalString(args, "period");
  if (range) {
    const match = range.match(/^(\d{1,2})-(\d{1,2})$/);
    if (!match) fail("usage", "--period 格式为 1-4");
    const startPeriod = Number(match[1]);
    const endPeriod = Number(match[2]);
    if (
      startPeriod < 1 ||
      endPeriod > PERIODS_PER_DAY ||
      endPeriod < startPeriod
    ) {
      fail("usage", "--period 需要 1–12，且结束不小于开始");
    }
    return { startPeriod, endPeriod };
  }
  const startPeriod = optionalString(args, "start-period")
    ? parsePeriod(args["start-period"], "start-period")
    : 1;
  const endPeriod = optionalString(args, "end-period")
    ? parsePeriod(args["end-period"], "end-period")
    : PERIODS_PER_DAY;
  if (endPeriod < startPeriod) {
    fail("usage", "--end-period 不能早于 --start-period");
  }
  return { startPeriod, endPeriod };
}

function baseUrl(args) {
  const value = optionalString(args, "url") || process.env.GANTT_URL || DEFAULT_URL;
  return value.replace(/\/+$/, "");
}

function authHeaders() {
  const token = process.env.GANTT_TOKEN?.trim();
  if (token) return { Authorization: `Bearer ${token}` };
  fail(
    "unauthorized",
    "没有认证信息。设置 GANTT_TOKEN（workspace agent token）。",
    null,
    2,
  );
}

async function requestApi(args, pathname, method = "GET", body) {
  const url = `${baseUrl(args)}${pathname}`;
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        ...authHeaders(),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
  } catch (error) {
    fail(
      "network",
      `连不上 ${baseUrl(args)}：${error instanceof Error ? error.message : String(error)}`,
      null,
      1,
    );
  }
  if (response.status === 401) fail("unauthorized", "Agent token 无效。", null, 2);
  if (response.status === 409) {
    const data = await response.json().catch(() => null);
    fail(
      "conflict",
      `云端已更新到 revision ${data?.state?.revision ?? "?"}，本次没有写入。`,
      { remoteRevision: data?.state?.revision ?? null },
      3,
    );
  }
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    const details = data?.details || data?.error || `HTTP ${response.status}`;
    fail(
      "server",
      `服务器拒绝请求：${Array.isArray(details) ? details.join("; ") : details}`,
      data,
      4,
    );
  }
  return response.json();
}

async function getState(args) {
  const state = await requestApi(args, "/api/state");
  const validation = validateSnapshot({
    schemaVersion: state.schemaVersion ?? SCHEMA_VERSION,
    revision: state.revision,
    updatedAt: state.updatedAt,
    initialized: state.initialized,
    tasks: state.tasks,
    zones: state.zones,
    scheduleBlocks: state.scheduleBlocks ?? [],
    courseSessions: state.courseSessions ?? [],
  });
  if (!validation.ok) {
    fail("bad_remote", "云端数据不符合 schema v2。", validation.errors, 4);
  }
  return state;
}

async function commit(args, state, next, summary) {
  const candidate = {
    schemaVersion: SCHEMA_VERSION,
    revision: state.revision,
    updatedAt: state.updatedAt,
    initialized: state.initialized,
    tasks: next.tasks,
    zones: next.zones,
    scheduleBlocks: next.scheduleBlocks,
    courseSessions: next.courseSessions,
  };
  const validation = validateSnapshot(candidate);
  if (!validation.ok) fail("invalid", "修改后的数据不符合 schema v2，未写入。", validation.errors, 4);
  if (args["dry-run"] || args.dryRun) {
    return {
      ok: true,
      dryRun: true,
      revision: state.revision,
      summary,
      counts: {
        tasks: candidate.tasks.length,
        zones: candidate.zones.length,
        scheduleBlocks: candidate.scheduleBlocks.length,
        courseSessions: candidate.courseSessions.length,
      },
    };
  }
  const saved = await requestApi(args, "/api/state", "PUT", {
    schemaVersion: SCHEMA_VERSION,
    baseRevision: state.revision,
    tasks: candidate.tasks,
    zones: candidate.zones,
    scheduleBlocks: candidate.scheduleBlocks,
    courseSessions: candidate.courseSessions,
  });
  const after = validateSnapshot(saved);
  if (!after.ok) fail("bad_server", "服务器返回的数据不符合 schema v2。", after.errors, 4);
  return {
    ok: true,
    dryRun: false,
    revision: saved.revision,
    updatedAt: saved.updatedAt,
    summary,
    counts: {
      tasks: saved.tasks.length,
      zones: saved.zones.length,
      scheduleBlocks: saved.scheduleBlocks.length,
      courseSessions: saved.courseSessions.length,
    },
  };
}

function childrenOf(zones, parentId) {
  return zones.filter((zone) => zone.parentId === parentId);
}

function hasChildren(zones, zoneId) {
  return zones.some((zone) => zone.parentId === zoneId);
}

function zoneMap(zones) {
  return new Map(zones.map((zone) => [zone.id, zone]));
}

function nextOrder(items) {
  const values = items.map((item) => Number(item.order) || 0);
  return (values.length ? Math.max(...values) : 0) + 10;
}

function newId(prefix, used) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const candidate = `${prefix}-${Date.now().toString(36)}-${crypto
      .randomBytes(3)
      .toString("hex")}`;
    if (!used.has(candidate)) return candidate;
  }
  fail("id", "无法生成唯一 id");
}

function resolveZoneByName(zones, query, { allowGroup = true } = {}) {
  const byId = zones.find((zone) => zone.id === query);
  if (byId) {
    if (!allowGroup && hasChildren(zones, byId.id)) {
      fail("not_project", `「${byId.name}」是分区，不是项目。`);
    }
    return byId;
  }
  const matches = zones.filter((zone) => zone.name === query);
  if (matches.length === 0) fail("not_found", `找不到分区/项目「${query}」。`);
  if (matches.length > 1) {
    fail("ambiguous", `「${query}」有多个同名项，请用 id。`, {
      candidates: matches.map((zone) => ({ id: zone.id, name: zone.name })),
    });
  }
  const match = matches[0];
  if (!allowGroup && hasChildren(zones, match.id)) {
    fail("not_project", `「${match.name}」是分区，不是项目。`);
  }
  return match;
}

function resolveProject(state, args, queryKey = "project", idKey = "project-id") {
  const id = optionalString(args, idKey);
  if (id) {
    const zone = state.zones.find((item) => item.id === id);
    if (!zone) fail("not_found", `找不到项目 id「${id}」。`);
    if (hasChildren(state.zones, zone.id)) fail("not_project", `「${zone.name}」是分区，不是项目。`);
    return zone;
  }
  const query = requireArg(args, queryKey, "项目名或 id");
  return resolveZoneByName(state.zones, query, { allowGroup: false });
}

function scopeZoneIds(zones, zone) {
  const ids = new Set([zone.id]);
  for (const child of childrenOf(zones, zone.id)) ids.add(child.id);
  return ids;
}

function taskProjectName(state, task) {
  return zoneMap(state.zones).get(task.zoneId)?.name || task.zoneId;
}

function blocksOf(state, taskId) {
  return state.scheduleBlocks
    .filter((block) => block.taskId === taskId)
    .sort((a, b) => a.date.localeCompare(b.date) || a.startPeriod - b.startPeriod);
}

function taskFirstDate(state, task) {
  return blocksOf(state, task.id)[0]?.date ?? "9999-12-31";
}

function taskDeadlineOf(state, task) {
  return taskDeadline(task.id, state.scheduleBlocks);
}

function sortTasks(state, tasks) {
  return [...tasks].sort((a, b) => {
    const dateDiff = taskFirstDate(state, a).localeCompare(taskFirstDate(state, b));
    if (dateDiff !== 0) return dateDiff;
    return (Number(a.order) || 0) - (Number(b.order) || 0);
  });
}

function formatBlocks(state, task) {
  const blocks = blocksOf(state, task.id);
  if (blocks.length === 0) return "未安排";
  return blocks.map((block) => `${block.date} ${block.startPeriod}-${block.endPeriod}`).join("；");
}

function printTask(state, task) {
  console.log(
    `${task.done ? "[x]" : "[ ]"} ${formatBlocks(state, task)}  ${taskProjectName(state, task)}  ${task.title}  [${task.id}]`,
  );
}

function printResult(args, result) {
  if (boolArg(args.json)) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (result.dryRun) {
    console.log(`DRY RUN · revision ${result.revision} · ${result.summary}`);
    console.log("没有写入云端。");
    return;
  }
  console.log(`OK · revision ${result.revision} · ${result.summary}`);
}

function printError(error, json) {
  if (json) {
    console.log(
      JSON.stringify(
        { ok: false, code: error.code || "error", message: error.message, details: error.details || null },
        null,
        2,
      ),
    );
  } else {
    console.error(`错误 [${error.code || "error"}]: ${error.message}`);
    if (Array.isArray(error.details)) {
      for (const detail of error.details.slice(0, 20)) console.error(`- ${detail}`);
    }
  }
}

function printHelp() {
  console.log(`三线 Gantt agent CLI (schema v2)

用法：
  node agent/gantt.mjs <command> [options]

任务：
  state                         查看 revision / 数量
  projects                      列出分区和项目
  tasks [--project X] [--from D] [--to D] [--todo|--done] [--json]
  add-task --project X --title T [--note S] [--date D --period 1-4 | --start-period N --end-period N]
  update-task --id ID [--title T] [--note S] [--project X] [--done|--undone]
  schedule --id ID --date D --period 1-4
  unschedule --id ID [--block-id ID]
  done --id ID [--undo]
  delete-task --id ID [--yes]

项目/分区：
  add-project --name N [--parent X] [--color '#RRGGBB']
  update-project --id ID [--name N] [--color '#RRGGBB'] [--order N]
  delete-project --id ID [--yes]

课程（给 AI 批量导入用）：
  courses [--from D] [--to D] [--json]
  import-courses --file FILE --from D --to D [--mode replace-range|upsert] [--dry-run]
  today [--date D] [--json]
  week [--date D] [--json]
  backlog [--json]

其他：
  export [--file PATH]
  validate
  help

通用：
  --url URL / GANTT_URL
  GANTT_TOKEN
  --dry-run
  --json
  --yes

日期：YYYY-MM-DD；课节：1–12（上午 1–4，下午 5–8，晚上 9–12）。
任务的 DDL 自动取最后一个日程块的日期，不单独填写。
`);
}

async function commandState(args) {
  const state = await getState(args);
  const summary = {
    schemaVersion: state.schemaVersion,
    revision: state.revision,
    initialized: state.initialized,
    tasks: state.tasks.length,
    zones: state.zones.length,
    scheduleBlocks: state.scheduleBlocks.length,
    courseSessions: state.courseSessions.length,
    updatedAt: state.updatedAt,
  };
  if (boolArg(args.json)) {
    console.log(JSON.stringify({ ok: true, ...summary }, null, 2));
    return;
  }
  console.log(`revision ${summary.revision}`);
  console.log(`schema v${summary.schemaVersion} · ${summary.tasks} 个任务 · ${summary.zones} 个分区/项目`);
  console.log(`${summary.scheduleBlocks} 个日程块 · ${summary.courseSessions} 个课程场次`);
}

async function commandProjects(args) {
  const state = await getState(args);
  const tops = state.zones
    .filter((zone) => zone.parentId === null)
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
  for (const top of tops) {
    const children = childrenOf(state.zones, top.id);
    if (children.length === 0) {
      const count = state.tasks.filter((task) => task.zoneId === top.id).length;
      console.log(`${top.name}  (${count} 个任务)  [${top.id}]`);
      continue;
    }
    console.log(`${top.name}  [分区 ${top.id}]`);
    for (const child of children.sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))) {
      const count = state.tasks.filter((task) => task.zoneId === child.id).length;
      console.log(`  - ${child.name}  (${count} 个任务)  [${child.id}]`);
    }
  }
}

async function commandTasks(args) {
  const state = await getState(args);
  const project = optionalString(args, "project") || optionalString(args, "project-id");
  const zone = project
    ? state.zones.find((item) => item.id === project) || resolveZoneByName(state.zones, project)
    : null;
  const scope = zone ? scopeZoneIds(state.zones, zone) : null;
  const from = optionalString(args, "from");
  const to = optionalString(args, "to");
  if (from && !isValidDate(from)) fail("usage", "--from 需要 YYYY-MM-DD");
  if (to && !isValidDate(to)) fail("usage", "--to 需要 YYYY-MM-DD");
  const done = args.done === true ? true : args.todo === true ? false : null;
  const list = sortTasks(
    state,
    state.tasks.filter((task) => {
      if (scope && !scope.has(task.zoneId)) return false;
      if (done !== null && task.done !== done) return false;
      if (from || to) {
        const blocks = blocksOf(state, task.id);
        if (!blocks.some((block) => (!from || block.date >= from) && (!to || block.date <= to))) return false;
      }
      return true;
    }),
  );
  if (boolArg(args.json)) {
    console.log(JSON.stringify({ ok: true, revision: state.revision, tasks: list.map((task) => ({
      ...task,
      deadline: taskDeadlineOf(state, task),
      blocks: blocksOf(state, task.id),
      project: taskProjectName(state, task),
    })) }, null, 2));
    return;
  }
  for (const task of list) printTask(state, task);
  console.log(`\n共 ${list.length} 条（revision ${state.revision}）`);
}

async function commandAddTask(args) {
  const state = await getState(args);
  const project = resolveProject(state, args);
  const title = requireArg(args, "title", "任务标题").slice(0, 200);
  const note = optionalString(args, "note") || "";
  const used = new Set(state.tasks.map((task) => task.id));
  const task = {
    id: newId("task", used),
    zoneId: project.id,
    title,
    done: false,
    note,
    order: nextOrder(state.tasks.filter((item) => item.zoneId === project.id)),
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  const scheduleBlocks = [...state.scheduleBlocks];
  const date = optionalString(args, "date");
  if (date) {
    const periods = parsePeriodRange(args);
    const block = {
      id: newId("blk", new Set(scheduleBlocks.map((item) => item.id))),
      taskId: task.id,
      date: parseDateArg(date),
      startPeriod: periods.startPeriod,
      endPeriod: periods.endPeriod,
    };
    scheduleBlocks.push(block);
  }
  const result = await commit(args, state, {
    ...state,
    tasks: [...state.tasks, task],
    scheduleBlocks,
  }, `新增任务「${title}」${date ? ` · ${date} ${parsePeriodRange(args).startPeriod}-${parsePeriodRange(args).endPeriod}` : " · 未安排"}`);
  printResult(args, result);
}

async function commandUpdateTask(args) {
  const state = await getState(args);
  const id = requireArg(args, "id", "任务 id");
  const task = state.tasks.find((item) => item.id === id);
  if (!task) fail("not_found", `找不到任务「${id}」。`);
  const next = { ...task };
  if (optionalString(args, "title")) next.title = args.title.trim().slice(0, 200);
  if (optionalString(args, "note") !== undefined) next.note = args.note;
  if (args.done === true) next.done = true;
  if (args.undone === true) next.done = false;
  if (optionalString(args, "project") || optionalString(args, "project-id")) {
    next.zoneId = resolveProject(state, args).id;
  }
  next.updatedAt = Date.now();
  const result = await commit(args, state, {
    ...state,
    tasks: state.tasks.map((item) => (item.id === id ? next : item)),
  }, `更新任务「${next.title}」`);
  printResult(args, result);
}

async function commandSchedule(args) {
  const state = await getState(args);
  const id = requireArg(args, "id", "任务 id");
  const task = state.tasks.find((item) => item.id === id);
  if (!task) fail("not_found", `找不到任务「${id}」。`);
  const date = parseDateArg(requireArg(args, "date"), "date");
  const periods = parsePeriodRange(args);
  const block = {
    id: newId("blk", new Set(state.scheduleBlocks.map((item) => item.id))),
    taskId: id,
    date,
    startPeriod: periods.startPeriod,
    endPeriod: periods.endPeriod,
  };
  const result = await commit(args, state, {
    ...state,
    scheduleBlocks: [...state.scheduleBlocks, block],
  }, `安排「${task.title}」${date} ${block.startPeriod}-${block.endPeriod}`);
  printResult(args, result);
}

async function commandUnschedule(args) {
  const state = await getState(args);
  const id = requireArg(args, "id", "任务 id");
  const task = state.tasks.find((item) => item.id === id);
  if (!task) fail("not_found", `找不到任务「${id}」。`);
  const blockId = optionalString(args, "block-id");
  const nextBlocks = state.scheduleBlocks.filter((block) => {
    if (block.taskId !== id) return true;
    if (blockId) return block.id !== blockId;
    return false;
  });
  if (nextBlocks.length === state.scheduleBlocks.length) {
    fail("not_found", "没有找到要移除的日程块。");
  }
  const result = await commit(args, state, { ...state, scheduleBlocks: nextBlocks }, `取消「${task.title}」的日程`);
  printResult(args, result);
}

async function commandDone(args) {
  const state = await getState(args);
  const id = requireArg(args, "id", "任务 id");
  const task = state.tasks.find((item) => item.id === id);
  if (!task) fail("not_found", `找不到任务「${id}」。`);
  const done = args.undo === true ? false : true;
  const result = await commit(args, state, {
    ...state,
    tasks: state.tasks.map((item) =>
      item.id === id ? { ...item, done, updatedAt: Date.now() } : item,
    ),
  }, `${done ? "完成" : "取消完成"}「${task.title}」`);
  printResult(args, result);
}

async function commandAddProject(args) {
  const state = await getState(args);
  const name = requireArg(args, "name", "名称").slice(0, 80);
  const parentQuery = optionalString(args, "parent");
  const parent = parentQuery ? resolveZoneByName(state.zones, parentQuery) : null;
  if (parent && parent.parentId !== null) fail("usage", "父级必须是顶级分区。");
  const siblings = state.zones.filter((zone) => zone.parentId === (parent?.id ?? null));
  if (siblings.some((zone) => zone.name === name)) fail("exists", `同级已有「${name}」。`);
  const zone = {
    id: name === "其他" ? "other" : newId("zone", new Set(state.zones.map((item) => item.id))),
    name,
    parentId: parent?.id ?? null,
    color: optionalString(args, "color") || parent?.color || "#6B7280",
    order: nextOrder(siblings),
  };
  const result = await commit(args, state, { ...state, zones: [...state.zones, zone] }, `新增项目「${name}」`);
  printResult(args, result);
}

async function commandUpdateProject(args) {
  const state = await getState(args);
  const id = requireArg(args, "id", "项目 id");
  const zone = state.zones.find((item) => item.id === id);
  if (!zone) fail("not_found", `找不到项目「${id}」。`);
  const next = { ...zone };
  if (optionalString(args, "name")) next.name = args.name.trim().slice(0, 80);
  if (optionalString(args, "color")) next.color = args.color;
  if (optionalString(args, "order")) next.order = Number(args.order);
  if (state.zones.some((item) => item.parentId === zone.parentId && item.id !== id && item.name === next.name)) {
    fail("exists", `同级已有「${next.name}」。`);
  }
  const result = await commit(args, state, {
    ...state,
    zones: state.zones.map((item) => (item.id === id ? next : item)),
  }, `更新项目「${next.name}」`);
  printResult(args, result);
}

async function commandDeleteTask(args) {
  const state = await getState(args);
  const id = requireArg(args, "id", "任务 id");
  const task = state.tasks.find((item) => item.id === id);
  if (!task) fail("not_found", `找不到任务「${id}」。`);
  if (!boolArg(args.yes) && !args["dry-run"]) fail("confirm", "删除任务需要 --yes。");
  const result = await commit(args, state, {
    ...state,
    tasks: state.tasks.filter((item) => item.id !== id),
    scheduleBlocks: state.scheduleBlocks.filter((block) => block.taskId !== id),
  }, `删除任务「${task.title}」`);
  printResult(args, result);
}

async function commandDeleteProject(args) {
  const state = await getState(args);
  const id = requireArg(args, "id", "项目/分区 id");
  const zone = state.zones.find((item) => item.id === id);
  if (!zone) fail("not_found", `找不到项目「${id}」。`);
  if (zone.id === "other") fail("protected", "「其他」不能删除。");
  if (!boolArg(args.yes) && !args["dry-run"]) fail("confirm", "删除项目需要 --yes。");
  const ids = scopeZoneIds(state.zones, zone);
  const nextTasks = state.tasks.filter((task) => !ids.has(task.zoneId));
  const deletedTaskIds = new Set(state.tasks.filter((task) => ids.has(task.zoneId)).map((task) => task.id));
  const result = await commit(args, state, {
    ...state,
    zones: state.zones.filter((item) => !ids.has(item.id)),
    tasks: nextTasks,
    scheduleBlocks: state.scheduleBlocks.filter((block) => !deletedTaskIds.has(block.taskId)),
  }, `删除「${zone.name}」及其 ${deletedTaskIds.size} 个任务`);
  printResult(args, result);
}

async function commandToday(args) {
  const date = optionalString(args, "date") || new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
  const data = await requestApi(args, `/api/widget/today?date=${encodeURIComponent(date)}`);
  if (boolArg(args.json)) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  const today = data.today;
  console.log(`${today.date} · ${data.scheduledTaskCount} 个日程任务 · ${data.backlogCount} 个待安排`);
  if (today.courses.length) {
    console.log("课程：");
    for (const course of today.courses) {
      console.log(`  ${course.startPeriod}-${course.endPeriod}  ${course.name}${course.location ? ` · ${course.location}` : ""}`);
    }
  }
  if (today.tasks.length) {
    console.log("任务：");
    for (const task of today.tasks) console.log(`  ${task.startPeriod}-${task.endPeriod}  ${task.title}（${task.project}）`);
  }
  if (data.backlog.length) {
    console.log("待安排：");
    for (const task of data.backlog.slice(0, 6)) console.log(`  - ${task.title}（${task.project}）`);
  }
}

async function commandWeek(args) {
  const date = optionalString(args, "date") || new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
  const data = await requestApi(args, `/api/widget/week?date=${encodeURIComponent(date)}`);
  if (boolArg(args.json)) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  for (const day of data.days) {
    console.log(`${day.date} · ${day.tasks.length} 任务 / ${day.courses.length} 课程`);
    for (const course of day.courses) console.log(`  ${course.startPeriod}-${course.endPeriod}  ${course.name}`);
    for (const task of day.tasks) console.log(`  ${task.startPeriod}-${task.endPeriod}  ${task.title}（${task.project}）`);
  }
  console.log(`待安排 ${data.backlogCount} 个`);
}

async function commandBacklog(args) {
  const state = await getState(args);
  const list = sortTasks(state, state.tasks.filter((task) => blocksOf(state, task.id).length === 0));
  if (boolArg(args.json)) {
    console.log(JSON.stringify({ ok: true, revision: state.revision, tasks: list.map((task) => ({ ...task, project: taskProjectName(state, task) })) }, null, 2));
    return;
  }
  for (const task of list) console.log(`[ ] ${task.title}  ${taskProjectName(state, task)}  [${task.id}]`);
  console.log(`
${list.length} 个待安排（revision ${state.revision}）`);
}

async function commandCourses(args) {
  const state = await getState(args);
  const from = optionalString(args, "from");
  const to = optionalString(args, "to");
  const list = [...state.courseSessions]
    .filter((course) => (!from || course.date >= from) && (!to || course.date <= to))
    .sort((a, b) => a.date.localeCompare(b.date) || a.startPeriod - b.startPeriod || a.name.localeCompare(b.name));
  if (boolArg(args.json)) {
    console.log(JSON.stringify({ ok: true, revision: state.revision, courses: list }, null, 2));
    return;
  }
  for (const course of list) {
    console.log(`${course.date} ${course.startPeriod}-${course.endPeriod}  ${course.name}  ${course.teacher || ""}  ${course.location || ""}  [${course.id}]`);
  }
  console.log(`\n共 ${list.length} 个课程场次（revision ${state.revision}）`);
}

async function commandImportCourses(args) {
  const state = await getState(args);
  const file = requireArg(args, "file", "JSON 文件");
  const from = parseDateArg(requireArg(args, "from", "开始日期"), "from");
  const to = parseDateArg(requireArg(args, "to", "结束日期"), "to");
  const raw = JSON.parse(fs.readFileSync(path.resolve(file), "utf8"));
  const sessions = Array.isArray(raw) ? raw : raw.sessions;
  if (!Array.isArray(sessions)) fail("usage", "文件必须是数组，或 { sessions: [...] }");
  const mode = optionalString(args, "mode") || "replace-range";
  if (mode !== "replace-range" && mode !== "upsert") fail("usage", "--mode 只能是 replace-range 或 upsert");
  const result = await requestApi(args, "/api/course-sessions/bulk", "POST", {
    baseRevision: state.revision,
    mode,
    from,
    to,
    sessions,
    dryRun: boolArg(args["dry-run"]) || boolArg(args.dryRun),
  });
  console.log(JSON.stringify(result, null, 2));
}

async function commandExport(args) {
  const state = await getState(args);
  const file = optionalString(args, "file");
  const json = JSON.stringify(state, null, 2);
  if (file) {
    fs.writeFileSync(path.resolve(file), json + "\n");
    console.log(`已导出 ${file}`);
  } else {
    console.log(json);
  }
}

async function commandValidate(args) {
  const state = await getState(args);
  const validation = validateSnapshot({
    schemaVersion: state.schemaVersion,
    revision: state.revision,
    updatedAt: state.updatedAt,
    initialized: state.initialized,
    tasks: state.tasks,
    zones: state.zones,
    scheduleBlocks: state.scheduleBlocks,
    courseSessions: state.courseSessions,
  });
  if (boolArg(args.json)) {
    console.log(JSON.stringify({ ok: validation.ok, revision: state.revision, errors: validation.errors }, null, 2));
  } else if (validation.ok) {
    console.log(`schema v${SCHEMA_VERSION} 校验通过 · revision ${state.revision} · ${state.tasks.length} 个任务 · ${state.zones.length} 个分区/项目 · ${state.scheduleBlocks.length} 个日程块 · ${state.courseSessions.length} 个课程场次`);
  } else {
    console.error(`schema 校验失败（${validation.errors.length} 项）：`);
    for (const error of validation.errors.slice(0, 50)) console.error(`- ${error}`);
  }
  if (!validation.ok) process.exitCode = 4;
}

async function main() {
  const args = parseArgv(process.argv.slice(2));
  const command = args._[0] || "help";
  if (boolArg(args.help) || command === "help" || command === "--help") {
    printHelp();
    return;
  }
  try {
    switch (command) {
      case "state": await commandState(args); break;
      case "projects": await commandProjects(args); break;
      case "tasks": await commandTasks(args); break;
      case "add-task": await commandAddTask(args); break;
      case "update-task": await commandUpdateTask(args); break;
      case "schedule": await commandSchedule(args); break;
      case "unschedule": await commandUnschedule(args); break;
      case "done": await commandDone(args); break;
      case "add-project": await commandAddProject(args); break;
      case "update-project": await commandUpdateProject(args); break;
      case "delete-task": await commandDeleteTask(args); break;
      case "delete-project": await commandDeleteProject(args); break;
      case "courses": await commandCourses(args); break;
      case "import-courses": await commandImportCourses(args); break;
      case "today": await commandToday(args); break;
      case "week": await commandWeek(args); break;
      case "backlog": await commandBacklog(args); break;
      case "export": await commandExport(args); break;
      case "validate": await commandValidate(args); break;
      default: fail("usage", `未知命令「${command}」。运行 node agent/gantt.mjs help`);
    }
  } catch (error) {
    const json = boolArg(args.json);
    if (error instanceof CliError) {
      printError(error, json);
      process.exitCode = error.exitCode;
    } else {
      printError(
        { code: "unexpected", message: error instanceof Error ? error.message : String(error), details: null },
        json,
      );
      process.exitCode = 1;
    }
  }
}

main();
