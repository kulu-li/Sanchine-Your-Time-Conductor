import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import AccountDialog from "../components/AccountDialog";
import { Calendar, ChevronLeft, ChevronRight, Cloud } from "../components/Icons";
import type { AuthUser, AuthWorkspace } from "../auth/types";
import type { CloudStatus } from "../sync/useCloudSync";
import { addDays, clamp, formatRange, parseISO, startOfMonday, toISO, todayISO, weekdayCN } from "../date";
import { getZone } from "../data";
import { readStorage, writeStorage } from "../storage";
import type { TaskV2, ScheduleBlock, CourseSession, SnapshotV2 } from "./types";
import type { Zone } from "../types";
import TaskEditorV2 from "./TaskEditorV2";
import GanttDaily from "./GanttDaily";
import CourseEditor from "./CourseEditor";
import "./timetable.css";

interface Props {
  user: AuthUser;
  workspace: AuthWorkspace;
  onLogout: () => void;
  onUserUpdated: (user: AuthUser) => void;
}

interface EditorState {
  task: TaskV2;
  isNew: boolean;
  pendingBlock?: { date: string; startPeriod: number; endPeriod: number };
}

interface CreatingState {
  pointerId: number;
  date: string;
  startPeriod: number;
  endPeriod: number;
  startY: number;
  active: boolean;
}

interface DragTaskState {
  task: TaskV2;
  x: number;
  y: number;
  moved: boolean;
}

const PERIODS = Array.from({ length: 12 }, (_, index) => index + 1);
const ROW_H = 54;
const DRAG_EDIT_KEY = "tt-drag-edit";
const LAST_PROJECT_KEY = "tt-last-project";

function periodLabel(period: number): string {
  if (period <= 4) return "上午";
  if (period <= 8) return "下午";
  return "晚上";
}

function leafProjects(zones: Zone[]): Zone[] {
  const parentIds = new Set(zones.map((zone) => zone.parentId).filter(Boolean));
  return zones
    .filter((zone) => !parentIds.has(zone.id))
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
}

function taskBlocks(state: SnapshotV2 | null, taskId: string): ScheduleBlock[] {
  return (state?.scheduleBlocks ?? []).filter((block) => block.taskId === taskId);
}

function lastDate(state: SnapshotV2 | null, taskId: string): string | null {
  let result: string | null = null;
  for (const block of state?.scheduleBlocks ?? []) {
    if (block.taskId === taskId && (!result || block.date > result)) result = block.date;
  }
  return result;
}

function isDark(hex: string): boolean {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 < 145;
}

function lanePacking(blocks: ScheduleBlock[]) {
  const sorted = [...blocks].sort(
    (a, b) => a.startPeriod - b.startPeriod || a.endPeriod - b.endPeriod,
  );
  const laneEnds: number[] = [];
  const bars = sorted.map((block) => {
    let lane = laneEnds.findIndex((end) => end < block.startPeriod);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(block.endPeriod);
    } else {
      laneEnds[lane] = block.endPeriod;
    }
    return { block, lane };
  });
  return { bars, laneCount: Math.max(1, laneEnds.length) };
}

function blockStyle(startPeriod: number, endPeriod: number): CSSProperties {
  return {
    top: (startPeriod - 1) * ROW_H + 2,
    height: (endPeriod - startPeriod + 1) * ROW_H - 4,
  };
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function periodFromPoint(clientY: number, element: HTMLElement): number {
  const rect = element.getBoundingClientRect();
  return clamp(Math.floor((clientY - rect.top) / ROW_H) + 1, 1, 12);
}

export default function TimetableApp({ user, workspace, onLogout, onUserUpdated }: Props) {
  const [snapshot, setSnapshot] = useState<SnapshotV2 | null>(null);
  const [status, setStatus] = useState<CloudStatus>("connecting");
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const [courseMode, setCourseMode] = useState(false);
  const [sortMode, setSortMode] = useState<"order" | "deadline">("order");
  const [weekStart, setWeekStart] = useState(() => toISO(startOfMonday(new Date())));
  const [view, setView] = useState<"timetable" | "gantt">("timetable");
  const [ganttStart, setGanttStart] = useState(() => todayISO());
  const [ganttDays, setGanttDays] = useState(7);
  const [dragEdit, setDragEdit] = useState(() => readStorage(DRAG_EDIT_KEY) !== "0");
  const [lastProjectId, setLastProjectId] = useState(() => readStorage(LAST_PROJECT_KEY) || "other");
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [courseEditor, setCourseEditor] = useState<CourseSession | null>(null);
  const [creating, setCreating] = useState<CreatingState | null>(null);
  const [dragTask, setDragTask] = useState<DragTaskState | null>(null);
  const [courseDrag, setCourseDrag] = useState<{ course: CourseSession; x: number; y: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const busyRef = useRef(false);
  const savingRef = useRef(false);
  const editorRef = useRef<EditorState | null>(null);
  const creatingRef = useRef<CreatingState | null>(null);
  const dragRef = useRef<DragTaskState | null>(null);
  editorRef.current = editor;
  creatingRef.current = creating;
  dragRef.current = dragTask;

  useEffect(() => {
    writeStorage(DRAG_EDIT_KEY, dragEdit ? "1" : "0");
  }, [dragEdit]);

  useEffect(() => {
    writeStorage(LAST_PROJECT_KEY, lastProjectId);
  }, [lastProjectId]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 2800);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const load = useCallback(async () => {
    if (
      busyRef.current ||
      savingRef.current ||
      editorRef.current ||
      creatingRef.current ||
      dragRef.current
    ) {
      return;
    }
    busyRef.current = true;
    setStatus((previous) => (previous === "synced" ? previous : "connecting"));
    try {
      const response = await fetch("/api/state", {
        credentials: "same-origin",
        signal: AbortSignal.timeout(15000),
      });
      if (response.status === 401) {
        window.dispatchEvent(new CustomEvent("gantt:unauthorized"));
        return;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as SnapshotV2;
      setSnapshot(data);
      setLastSyncedAt(Date.now());
      setStatus("synced");
      setError(null);
    } catch {
      setStatus("offline");
      setError("连不上云端，显示上次读到的数据");
    } finally {
      busyRef.current = false;
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 8000);
    const online = () => void load();
    window.addEventListener("online", online);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", online);
    };
  }, [load]);

  const days = useMemo(
    () => Array.from({ length: 7 }, (_, index) => addDays(parseISO(weekStart), index)),
    [weekStart],
  );
  const today = todayISO();
  const tasks = snapshot?.tasks ?? [];
  const courses = snapshot?.courseSessions ?? [];
  const zones = snapshot?.zones ?? [];
  const zoneById = useMemo(() => new Map(zones.map((zone) => [zone.id, zone])), [zones]);
  const projects = useMemo(() => leafProjects(zones), [zones]);

  const blocksByDate = useMemo(() => {
    const map = new Map<string, ScheduleBlock[]>();
    for (const block of snapshot?.scheduleBlocks ?? []) {
      const list = map.get(block.date) ?? [];
      list.push(block);
      map.set(block.date, list);
    }
    return map;
  }, [snapshot?.scheduleBlocks]);

  const coursesByDate = useMemo(() => {
    const map = new Map<string, CourseSession[]>();
    for (const course of courses) {
      const list = map.get(course.date) ?? [];
      list.push(course);
      map.set(course.date, list);
    }
    return map;
  }, [courses]);

  const backlog = useMemo(() => {
    const withDates = tasks.map((task) => ({
      task,
      blocks: taskBlocks(snapshot, task.id),
      deadline: lastDate(snapshot, task.id),
    }));
    const unscheduled = withDates.filter((item) => item.blocks.length === 0);
    const scheduled = withDates.filter((item) => item.blocks.length > 0);
    const sorter = (a: typeof withDates[number], b: typeof withDates[number]) => {
      if (sortMode === "deadline") {
        const ad = a.deadline ?? "9999-12-31";
        const bd = b.deadline ?? "9999-12-31";
        if (ad !== bd) return ad.localeCompare(bd);
      }
      return (a.task.order || 0) - (b.task.order || 0);
    };
    return [...unscheduled.sort(sorter), ...scheduled.sort(sorter)];
  }, [tasks, snapshot, sortMode]);

  const saveSnapshot = async (next: SnapshotV2, summary: string): Promise<boolean> => {
    if (!snapshot || savingRef.current) return false;
    savingRef.current = true;
    setSaving(true);
    setStatus("syncing");
    setError(null);
    try {
      const response = await fetch("/api/state", {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          schemaVersion: 2,
          baseRevision: snapshot.revision,
          tasks: next.tasks,
          zones: next.zones,
          scheduleBlocks: next.scheduleBlocks,
          courseSessions: next.courseSessions,
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (response.status === 401) {
        window.dispatchEvent(new CustomEvent("gantt:unauthorized"));
        return false;
      }
      if (response.status === 409) {
        setToast("云端已更新，正在重新加载");
        savingRef.current = false;
        setSaving(false);
        await load();
        return false;
      }
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error || `HTTP ${response.status}`);
      }
      const saved = (await response.json()) as SnapshotV2;
      setSnapshot(saved);
      setLastSyncedAt(Date.now());
      setStatus("synced");
      setToast(summary);
      return true;
    } catch {
      setStatus("offline");
      setError("保存失败，数据仍在本地界面，请检查网络后重试");
      setToast("保存失败");
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const defaultProjectId = () => {
    if (projects.some((zone) => zone.id === lastProjectId)) return lastProjectId;
    return projects.find((zone) => zone.id === "other")?.id ?? projects[0]?.id ?? "";
  };

  const addBlock = async (task: TaskV2, startPeriod: number, endPeriod: number, date: string) => {
    if (!snapshot) return;
    const block: ScheduleBlock = {
      id: makeId("blk"),
      taskId: task.id,
      date,
      startPeriod,
      endPeriod,
    };
    await saveSnapshot(
      { ...snapshot, scheduleBlocks: [...snapshot.scheduleBlocks, block] },
      `已把「${task.title}」排到 ${date} ${startPeriod}-${endPeriod}`,
    );
  };

  const moveTaskToProject = async (task: TaskV2, zoneId: string) => {
    if (!snapshot) return;
    const zone = snapshot.zones.find((item) => item.id === zoneId);
    if (!zone || zoneId === task.zoneId) return;
    await saveSnapshot(
      {
        ...snapshot,
        tasks: snapshot.tasks.map((item) =>
          item.id === task.id ? { ...item, zoneId, updatedAt: Date.now() } : item,
        ),
      },
      `已把「${task.title}」移到「${zone.name}」`,
    );
  };

  const createTaskWithBlock = async (
    title: string,
    zoneId: string,
    date: string,
    startPeriod: number,
    endPeriod: number,
  ) => {
    if (!snapshot) return;
    const now = Date.now();
    const task: TaskV2 = {
      id: makeId("task"),
      zoneId,
      title,
      done: false,
      note: "",
      order: (tasks.filter((item) => item.zoneId === zoneId).reduce((max, item) => Math.max(max, item.order || 0), 0) || 0) + 10,
      createdAt: now,
      updatedAt: now,
    };
    const block: ScheduleBlock = {
      id: makeId("blk"),
      taskId: task.id,
      date,
      startPeriod,
      endPeriod,
    };
    const ok = await saveSnapshot(
      {
        ...snapshot,
        tasks: [...snapshot.tasks, task],
        scheduleBlocks: [...snapshot.scheduleBlocks, block],
      },
      `已新建「${title}」`,
    );
    if (ok) setLastProjectId(zoneId);
  };

  const startCreate = (event: ReactPointerEvent<HTMLDivElement>, date: string) => {
    if (courseMode || event.button !== 0) return;
    if ((event.target as HTMLElement).closest(".tt-task-block, .tt-course-block")) return;
    event.preventDefault();
    event.stopPropagation();
    const period = periodFromPoint(event.clientY, event.currentTarget);
    event.currentTarget.setPointerCapture(event.pointerId);
    setCreating({
      pointerId: event.pointerId,
      date,
      startPeriod: period,
      endPeriod: period,
      startY: event.clientY,
      active: false,
    });
  };

  const moveCreate = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = creatingRef.current;
    if (!current || current.pointerId !== event.pointerId) return;
    event.preventDefault();
    const period = periodFromPoint(event.clientY, event.currentTarget);
    const active = current.active || Math.abs(event.clientY - current.startY) > 4;
    setCreating({ ...current, endPeriod: period, active });
  };

  const finishCreate = (event: ReactPointerEvent<HTMLDivElement>, cancelled = false) => {
    const current = creatingRef.current;
    if (!current || current.pointerId !== event.pointerId) return;
    setCreating(null);
    if (cancelled || !current.active) return;
    const startPeriod = Math.min(current.startPeriod, current.endPeriod);
    const endPeriod = Math.max(current.startPeriod, current.endPeriod);
    if (dragEdit) {
      const now = Date.now();
      const zoneId = defaultProjectId();
      const task: TaskV2 = {
        id: makeId("task"),
        zoneId,
        title: "",
        done: false,
        note: "",
        order: (tasks.filter((item) => item.zoneId === zoneId).reduce((max, item) => Math.max(max, item.order || 0), 0) || 0) + 10,
        createdAt: now,
        updatedAt: now,
      };
      setEditor({
        task,
        isNew: true,
        pendingBlock: { date: current.date, startPeriod, endPeriod },
      });
      return;
    }
    const zoneId = projects.find((zone) => zone.id === "other")?.id ?? projects[0]?.id;
    if (!zoneId) return;
    void createTaskWithBlock("待办", zoneId, current.date, startPeriod, endPeriod);
  };

  const openTask = (task: TaskV2) => {
    setEditor({ task, isNew: false });
  };

  const saveEditor = async (patch: { title: string; zoneId: string; note: string }) => {
    if (!editor || !snapshot) return;
    if (editor.isNew) {
      const timestamp = Date.now();
      const task: TaskV2 = { ...editor.task, ...patch, updatedAt: timestamp };
      const block = editor.pendingBlock
        ? {
            id: makeId("blk"),
            taskId: task.id,
            date: editor.pendingBlock.date,
            startPeriod: editor.pendingBlock.startPeriod,
            endPeriod: editor.pendingBlock.endPeriod,
          }
        : null;
      const ok = await saveSnapshot(
        {
          ...snapshot,
          tasks: [...snapshot.tasks, task],
          scheduleBlocks: block ? [...snapshot.scheduleBlocks, block] : snapshot.scheduleBlocks,
        },
        `已新建「${task.title}」`,
      );
      if (ok) {
        setLastProjectId(patch.zoneId);
        setEditor(null);
      }
      return;
    }
    const task = { ...editor.task, ...patch, updatedAt: Date.now() };
    const ok = await saveSnapshot(
      {
        ...snapshot,
        tasks: snapshot.tasks.map((item) => (item.id === task.id ? task : item)),
      },
      `已更新「${task.title}」`,
    );
    if (ok) {
      setLastProjectId(patch.zoneId);
      setEditor(null);
    }
  };

  const saveCourse = async (patch: { name: string; teacher: string; location: string; note: string }) => {
    if (!snapshot || !courseEditor) return;
    const updated = { ...courseEditor, ...patch, updatedAt: Date.now() };
    const ok = await saveSnapshot(
      {
        ...snapshot,
        courseSessions: snapshot.courseSessions.map((course) =>
          course.id === updated.id ? updated : course,
        ),
      },
      `已更新课程「${updated.name}」`,
    );
    if (ok) setCourseEditor(null);
  };

  const deleteCourse = async () => {
    if (!snapshot || !courseEditor) return;
    const ok = await saveSnapshot(
      {
        ...snapshot,
        courseSessions: snapshot.courseSessions.filter((course) => course.id !== courseEditor.id),
      },
      `已删除课程「${courseEditor.name}」`,
    );
    if (ok) setCourseEditor(null);
  };

  const beginCourseDrag = (
    event: ReactPointerEvent<HTMLElement>,
    course: CourseSession,
    mode: "move" | "resize-start" | "resize-end",
  ) => {
    if (!courseMode || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const originalStart = course.startPeriod;
    const originalEnd = course.endPeriod;
    const duration = originalEnd - originalStart;
    const block = event.currentTarget.closest<HTMLElement>(".tt-course-block");
    const day = block?.closest<HTMLElement>("[data-tt-date]");
    if (!day?.dataset.ttDate) return;
    const grabOffset = periodFromPoint(startY, day) - originalStart;
    let current = {
      date: course.date,
      startPeriod: originalStart,
      endPeriod: originalEnd,
    };
    let moved = false;

    const onMove = (moveEvent: PointerEvent) => {
      if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) > 4) moved = true;
      const target = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY) as HTMLElement | null;
      const targetDay = target?.closest<HTMLElement>("[data-tt-date]");
      if (!targetDay?.dataset.ttDate) return;
      const period = periodFromPoint(moveEvent.clientY, targetDay);
      if (mode === "move") {
        const startPeriod = clamp(period - grabOffset, 1, 12 - duration);
        current = {
          date: targetDay.dataset.ttDate,
          startPeriod,
          endPeriod: startPeriod + duration,
        };
      } else if (mode === "resize-start") {
        current = {
          ...current,
          startPeriod: clamp(period, 1, originalEnd),
        };
      } else {
        current = {
          ...current,
          endPeriod: clamp(period, originalStart, 12),
        };
      }
      setCourseDrag({ course, x: moveEvent.clientX, y: moveEvent.clientY });
    };

    const onUp = () => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      setCourseDrag(null);
      if (!moved) {
        setCourseEditor(course);
        return;
      }
      if (!snapshot) return;
      const next = {
        ...course,
        date: current.date,
        startPeriod: current.startPeriod,
        endPeriod: current.endPeriod,
        updatedAt: Date.now(),
      };
      void saveSnapshot(
        {
          ...snapshot,
          courseSessions: snapshot.courseSessions.map((item) => (item.id === next.id ? next : item)),
        },
        `已调整课程「${next.name}」`,
      );
    };

    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
  };

  const deleteTask = async () => {
    if (!editor || !snapshot) return;
    const id = editor.task.id;
    const ok = await saveSnapshot(
      {
        ...snapshot,
        tasks: snapshot.tasks.filter((item) => item.id !== id),
        scheduleBlocks: snapshot.scheduleBlocks.filter((block) => block.taskId !== id),
      },
      `已删除「${editor.task.title}」`,
    );
    if (ok) setEditor(null);
  };

  const beginBacklogDrag = (event: ReactPointerEvent<HTMLDivElement>, task: TaskV2) => {
    if (courseMode || event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startY = event.clientY;
    let moved = false;
    setDragTask({ task, x: startX, y: startY, moved: false });
    const onMove = (moveEvent: PointerEvent) => {
      if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) > 5) moved = true;
      setDragTask({ task, x: moveEvent.clientX, y: moveEvent.clientY, moved });
    };
    const onUp = (upEvent: PointerEvent) => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      setDragTask(null);
      if (!moved) {
        openTask(task);
        return;
      }
      const element = document.elementFromPoint(upEvent.clientX, upEvent.clientY) as HTMLElement | null;
      const day = element?.closest<HTMLElement>("[data-tt-date]");
      if (!day?.dataset.ttDate) return;
      const startPeriod = periodFromPoint(upEvent.clientY, day);
      void addBlock(task, startPeriod, startPeriod, day.dataset.ttDate);
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
  };

  const statusLabel =
    status === "synced"
      ? "云端已同步"
      : status === "offline"
        ? "离线 · 只读"
        : status === "syncing"
          ? "保存中…"
          : "连接中";

  return (
    <div className="tt-app">
      <header className="tt-topbar">
        <div className="tt-brand">
          <div className="tt-brand-mark" aria-hidden="true"><span /><span /><span /></div>
          <div><strong>三线</strong><small>日程</small></div>
        </div>

        <div className="tt-view-switch" role="group" aria-label="视图">
          <button className={view === "timetable" ? "is-active" : ""} onClick={() => setView("timetable")}>日程</button>
          <button className={view === "gantt" ? "is-active" : ""} onClick={() => setView("gantt")}>甘特</button>
        </div>

        <div className="tt-week-nav">
          <button className="tt-icon-btn" onClick={() => {
            if (view === "timetable") setWeekStart(toISO(addDays(parseISO(weekStart), -7)));
            else setGanttStart(toISO(addDays(parseISO(ganttStart), -ganttDays)));
          }} aria-label={view === "timetable" ? "上一周" : "上一段"}>
            <ChevronLeft size={14} />
          </button>
          <div className="tt-week-center">
            <input
              type="date"
              value={view === "timetable" ? weekStart : ganttStart}
              onChange={(event) => {
                if (!event.target.value) return;
                if (view === "timetable") setWeekStart(toISO(startOfMonday(parseISO(event.target.value))));
                else setGanttStart(event.target.value);
              }}
              aria-label={view === "timetable" ? "选择周" : "选择起始日期"}
            />
            <span>
              {view === "timetable"
                ? formatRange(weekStart, 7)
                : formatRange(ganttStart, ganttDays)}
            </span>
          </div>
          <button className="tt-icon-btn" onClick={() => {
            if (view === "timetable") setWeekStart(toISO(addDays(parseISO(weekStart), 7)));
            else setGanttStart(toISO(addDays(parseISO(ganttStart), ganttDays)));
          }} aria-label={view === "timetable" ? "下一周" : "下一段"}>
            <ChevronRight size={14} />
          </button>
        </div>

        {view === "gantt" && (
          <div className="tt-range-switch" role="group" aria-label="甘特范围">
            {[7, 14, 30].map((value) => (
              <button key={value} className={ganttDays === value ? "is-active" : ""} onClick={() => setGanttDays(value)}>
                {value === 7 ? "周" : value === 14 ? "双周" : "月"}
              </button>
            ))}
          </div>
        )}

        {view === "timetable" && (
          <>
            <button
              className={`tt-course-toggle ${courseMode ? "is-on" : ""}`}
              onClick={() => setCourseMode((value) => !value)}
              aria-pressed={courseMode}
            >
              <span className="tt-toggle-dot" />
              课程模式
            </button>

            <button
              className={`tt-drag-toggle ${dragEdit ? "is-on" : ""}`}
              onClick={() => setDragEdit((value) => !value)}
              aria-pressed={dragEdit}
              title={dragEdit ? "拖拽后打开任务编辑，可自己命名" : "拖拽后直接创建「待办」"}
            >
              <span className="tt-toggle-dot" />
              拖拽填写
            </button>
          </>
        )}

        <div className="tt-topbar-spacer" />
        <button className={`tt-account tt-status-${status}`} onClick={() => setAccountOpen(true)}>
          <span className="tt-status-dot" />
          <Cloud size={14} />
          <span>{statusLabel}</span>
        </button>
      </header>

      {view === "gantt" ? (
        snapshot ? (
          <main className="tt-layout tt-gantt-layout">
            <GanttDaily
              snapshot={snapshot}
              startISO={ganttStart}
              days={ganttDays}
              onEditTask={openTask}
              onMoveTask={(task, zoneId) => void moveTaskToProject(task, zoneId)}
            />
          </main>
        ) : (
          <main className="tt-layout"><div className="tt-loading">正在读取日程…</div></main>
        )
      ) : (
        <main className="tt-layout">
        <section className="tt-board-wrap">
          <div className="tt-board-head">
            <div className="tt-corner">
              <Calendar size={13} />
              <span>本周</span>
            </div>
            {days.map((day) => (
              <div key={toISO(day)} className={`tt-day-head ${toISO(day) === today ? "is-today" : ""}`}>
                <strong>{weekdayCN(day)}</strong>
                <span>{toISO(day).slice(5).replace("-", "/")}</span>
              </div>
            ))}
          </div>

          <div className={`tt-board ${courseMode ? "is-course-mode" : ""}`}>
            <div className="tt-times">
              {PERIODS.map((period) => (
                <div className="tt-time-cell" key={period} style={{ height: ROW_H }}>
                  <span>{period}</span>
                  <small>{period === 1 || period === 5 || period === 9 ? periodLabel(period) : ""}</small>
                </div>
              ))}
            </div>
            {days.map((day) => {
              const date = toISO(day);
              const dayBlocks = blocksByDate.get(date) ?? [];
              const { bars, laneCount } = lanePacking(dayBlocks);
              return (
                <div
                  className={`tt-day-column ${date === today ? "is-today" : ""}`}
                  key={date}
                  data-tt-date={date}
                  style={{ height: PERIODS.length * ROW_H }}
                  onPointerDown={(event) => startCreate(event, date)}
                  onPointerMove={moveCreate}
                  onPointerUp={(event) => finishCreate(event)}
                  onPointerCancel={(event) => finishCreate(event, true)}
                >
                  {bars.map(({ block, lane }) => {
                    const task = tasks.find((item) => item.id === block.taskId);
                    if (!task) return null;
                    const zone = zoneById.get(task.zoneId);
                    const color = zone?.color ?? getZone(zones, task.zoneId).color;
                    const width = 100 / laneCount;
                    return (
                      <div
                        className={`tt-task-block ${task.done ? "is-done" : ""}`}
                        key={block.id}
                        style={{
                          ...blockStyle(block.startPeriod, block.endPeriod),
                          left: `calc(${lane * width}% + 4px)`,
                          width: `calc(${width}% - 8px)`,
                          background: color,
                          color: isDark(color) ? "#fff" : "#2b251d",
                        }}
                        title={`${task.title}${task.note ? `\n${task.note}` : ""}`}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={() => openTask(task)}
                      >
                        <strong>{task.title}</strong>
                        {task.note && <span>{task.note}</span>}
                      </div>
                    );
                  })}
                  {(coursesByDate.get(date) ?? []).map((course) => (
                    <div
                      className="tt-course-block"
                      key={course.id}
                      style={blockStyle(course.startPeriod, course.endPeriod)}
                      title={`${course.name}${course.teacher ? ` · ${course.teacher}` : ""}${course.location ? ` · ${course.location}` : ""}`}
                      onPointerDown={(event) => beginCourseDrag(event, course, "move")}
                    >
                      <span
                        className="tt-course-handle is-start"
                        onPointerDown={(event) => beginCourseDrag(event, course, "resize-start")}
                      />
                      <strong>{course.name}</strong>
                      <span>{[course.teacher, course.location].filter(Boolean).join(" · ")}</span>
                      <span
                        className="tt-course-handle is-end"
                        onPointerDown={(event) => beginCourseDrag(event, course, "resize-end")}
                      />
                    </div>
                  ))}
                  {creating?.date === date && creating.active && (
                    <div
                      className="tt-create-preview"
                      style={blockStyle(
                        Math.min(creating.startPeriod, creating.endPeriod),
                        Math.max(creating.startPeriod, creating.endPeriod),
                      )}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </section>

        <aside className="tt-backlog">
          <div className="tt-backlog-head">
            <div>
              <strong>待安排</strong>
              <span>{backlog.filter((item) => item.blocks.length === 0).length} 个未安排</span>
            </div>
            <div className="tt-sort-switch" role="group" aria-label="待安排排序">
              <button className={sortMode === "order" ? "is-active" : ""} onClick={() => setSortMode("order")}>甘特顺序</button>
              <button className={sortMode === "deadline" ? "is-active" : ""} onClick={() => setSortMode("deadline")}>DDL</button>
            </div>
          </div>
          <div className="tt-backlog-list">
            {backlog.map(({ task, blocks, deadline }) => {
              const zone = zoneById.get(task.zoneId);
              return (
                <div
                  className={`tt-backlog-row ${blocks.length ? "is-scheduled" : ""}`}
                  key={task.id}
                  onPointerDown={(event) => beginBacklogDrag(event, task)}
                  title={blocks.length ? "拖动可再添加一个日程块；点击编辑" : "拖到日程，或点击编辑"}
                >
                  <span className="tt-backlog-dot" style={{ background: zone?.color ?? "#999" }} />
                  <span className="tt-backlog-title">{task.title}</span>
                  {blocks.length > 0 && <span className="tt-backlog-badge">已排 {blocks.length}</span>}
                  <span className="tt-backlog-ddl">{deadline ? deadline.slice(5).replace("-", "/") : "—"}</span>
                </div>
              );
            })}
            {backlog.length === 0 && <p className="tt-empty">暂无任务</p>}
          </div>
        </aside>
        </main>
      )}

      <footer className="tt-footer">
        <span className={`tt-footer-status ${status === "offline" ? "is-offline" : ""}`}>
          <span className="tt-status-dot" />
          {statusLabel}
          {lastSyncedAt && status === "synced" ? " · 刚刚同步" : ""}
        </span>
        {error && <span className="tt-error">{error}</span>}
        {saving && <span>保存中…</span>}
      </footer>

      {dragTask && (
        <div className="tt-drag-ghost" style={{ left: dragTask.x + 12, top: dragTask.y - 12 }}>
          {dragTask.task.title}
        </div>
      )}
      {courseDrag && (
        <div className="tt-drag-ghost" style={{ left: courseDrag.x + 12, top: courseDrag.y - 12 }}>
          {courseDrag.course.name}
        </div>
      )}
      {toast && <div className="tt-toast">{toast}</div>}

      {editor && (
        <TaskEditorV2
          task={editor.task}
          zones={zones}
          isNew={editor.isNew}
          onSave={(patch) => void saveEditor(patch)}
          onDelete={editor.isNew ? undefined : () => void deleteTask()}
          onClose={() => setEditor(null)}
        />
      )}
      {courseEditor && (
        <CourseEditor
          course={courseEditor}
          onSave={(patch) => void saveCourse(patch)}
          onDelete={() => void deleteCourse()}
          onClose={() => setCourseEditor(null)}
        />
      )}
      {accountOpen && (
        <AccountDialog
          user={user}
          workspace={workspace}
          cloud={{ status, lastSyncedAt, error, syncNow: () => void load() }}
          onClose={() => setAccountOpen(false)}
          onLogout={onLogout}
          onUserUpdated={onUserUpdated}
        />
      )}
    </div>
  );
}
