import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import AccountDialog from "../components/AccountDialog";
import { Calendar, ChevronLeft, ChevronRight, Cloud } from "../components/Icons";
import type { AuthUser, AuthWorkspace } from "../auth/types";
import type { CloudStatus } from "../sync/useCloudSync";
import { addDays, formatRange, parseISO, startOfMonday, toISO, todayISO, weekdayCN } from "../date";
import { getZone } from "../data";
import type { TaskV2, ScheduleBlock, CourseSession, SnapshotV2 } from "./types";
import "./timetable.css";

interface Props {
  user: AuthUser;
  workspace: AuthWorkspace;
  onLogout: () => void;
  onUserUpdated: (user: AuthUser) => void;
}

const PERIODS = Array.from({ length: 12 }, (_, index) => index + 1);
const ROW_H = 54;

function periodLabel(period: number): string {
  if (period <= 4) return "上午";
  if (period <= 8) return "下午";
  return "晚上";
}

function taskBlocks(state: SnapshotV2, taskId: string): ScheduleBlock[] {
  return state.scheduleBlocks.filter((block) => block.taskId === taskId);
}

function lastDate(state: SnapshotV2, taskId: string): string | null {
  let result: string | null = null;
  for (const block of state.scheduleBlocks) {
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

function blockStyle(startPeriod: number, endPeriod: number): React.CSSProperties {
  return {
    top: (startPeriod - 1) * ROW_H + 2,
    height: (endPeriod - startPeriod + 1) * ROW_H - 4,
  };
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
  const busyRef = useRef(false);

  const load = useCallback(async () => {
    if (busyRef.current) return;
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
  const dayKeys = useMemo(() => days.map((day) => toISO(day)), [days]);
  const today = todayISO();

  const tasks = snapshot?.tasks ?? [];
  const courses = snapshot?.courseSessions ?? [];
  const zones = snapshot?.zones ?? [];
  const zoneById = useMemo(() => new Map(zones.map((zone) => [zone.id, zone])), [zones]);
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
      blocks: taskBlocks(snapshot ?? { scheduleBlocks: [] } as unknown as SnapshotV2, task.id),
      deadline: lastDate(snapshot ?? { scheduleBlocks: [] } as unknown as SnapshotV2, task.id),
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

  const statusLabel =
    status === "synced" ? "云端已同步" : status === "offline" ? "离线 · 只读" : "连接中";

  return (
    <div className="tt-app">
      <header className="tt-topbar">
        <div className="tt-brand">
          <div className="tt-brand-mark" aria-hidden="true"><span /><span /><span /></div>
          <div><strong>三线</strong><small>日程</small></div>
        </div>

        <div className="tt-week-nav">
          <button className="tt-icon-btn" onClick={() => setWeekStart(toISO(addDays(parseISO(weekStart), -7)))} aria-label="上一周">
            <ChevronLeft size={14} />
          </button>
          <div className="tt-week-center">
            <input
              type="date"
              value={weekStart}
              onChange={(event) => {
                if (event.target.value) setWeekStart(toISO(startOfMonday(parseISO(event.target.value))));
              }}
              aria-label="选择周"
            />
            <span>{formatRange(weekStart, 7)}</span>
          </div>
          <button className="tt-icon-btn" onClick={() => setWeekStart(toISO(addDays(parseISO(weekStart), 7)))} aria-label="下一周">
            <ChevronRight size={14} />
          </button>
        </div>

        <button
          className={`tt-course-toggle ${courseMode ? "is-on" : ""}`}
          onClick={() => setCourseMode((value) => !value)}
          aria-pressed={courseMode}
        >
          <span className="tt-toggle-dot" />
          课程模式
        </button>

        <div className="tt-topbar-spacer" />
        <button className={`tt-account tt-status-${status}`} onClick={() => setAccountOpen(true)}>
          <span className="tt-status-dot" />
          <Cloud size={14} />
          <span>{statusLabel}</span>
        </button>
      </header>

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
                <div className={`tt-day-column ${date === today ? "is-today" : ""}`} key={date} style={{ height: PERIODS.length * ROW_H }}>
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
                    >
                      <strong>{course.name}</strong>
                      <span>{[course.teacher, course.location].filter(Boolean).join(" · ")}</span>
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        </section>

        <aside className="tt-backlog">
          <div className="tt-backlog-head">
            <div>
              <strong>待安排</strong>
              <span>{tasks.filter((task) => taskBlocks(snapshot ?? { scheduleBlocks: [] } as unknown as SnapshotV2, task.id).length === 0).length} 个未安排</span>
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
                <div className={`tt-backlog-row ${blocks.length ? "is-scheduled" : ""}`} key={task.id}>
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

      <footer className="tt-footer">
        <span className={`tt-footer-status ${status === "offline" ? "is-offline" : ""}`}>
          <span className="tt-status-dot" />
          {statusLabel}
          {lastSyncedAt && status === "synced" ? " · 刚刚同步" : ""}
        </span>
        {error && <span className="tt-error">{error}</span>}
      </footer>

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
