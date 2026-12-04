import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { addDays, parseISO, toISO, todayISO, weekdayCN } from "../date";
import { getChildren, getTopZones } from "../data";
import type { Zone } from "../types";
import type { ScheduleBlock, SnapshotV2, TaskV2 } from "./types";
import "./timetable.css";

interface Props {
  snapshot: SnapshotV2;
  startISO: string;
  days: number;
  onEditTask: (task: TaskV2) => void;
  onMoveTask: (task: TaskV2, zoneId: string) => void;
}

const DAY_W = 88;
const ROW_H = 44;

interface Bar {
  task: TaskV2;
  block: ScheduleBlock;
  dayIndex: number;
  lane: number;
}

interface ProjectRow {
  zone: Zone;
  top: Zone;
  bars: Bar[];
  laneCount: number;
}

function isDark(hex: string): boolean {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 < 145;
}

function packBars(bars: Omit<Bar, "lane">[]): { bars: Bar[]; laneCount: number } {
  const sorted = [...bars].sort((a, b) => a.dayIndex - b.dayIndex || a.task.order - b.task.order);
  const laneEnds: number[] = [];
  const packed = sorted.map((bar) => {
    let lane = laneEnds.findIndex((end) => end < bar.dayIndex);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(bar.dayIndex);
    } else {
      laneEnds[lane] = bar.dayIndex;
    }
    return { ...bar, lane };
  });
  return { bars: packed, laneCount: Math.max(1, laneEnds.length) };
}

export default function GanttDaily({ snapshot, startISO, days, onEditTask, onMoveTask }: Props) {
  const dateList = useMemo(
    () => Array.from({ length: days }, (_, index) => toISO(addDays(parseISO(startISO), index))),
    [startISO, days],
  );
  const dateSet = useMemo(() => new Set(dateList), [dateList]);
  const taskById = useMemo(() => new Map(snapshot.tasks.map((task) => [task.id, task])), [snapshot.tasks]);
  const blocksByTask = useMemo(() => {
    const map = new Map<string, ScheduleBlock[]>();
    for (const block of snapshot.scheduleBlocks) {
      if (!dateSet.has(block.date)) continue;
      const list = map.get(block.taskId) ?? [];
      list.push(block);
      map.set(block.taskId, list);
    }
    return map;
  }, [snapshot.scheduleBlocks, dateSet]);

  const rows = useMemo(() => {
    const list: ProjectRow[] = [];
    for (const top of getTopZones(snapshot.zones)) {
      const children = getChildren(snapshot.zones, top.id);
      const projectZones = children.length > 0 ? children : [top];
      for (const zone of projectZones) {
        const bars: Omit<Bar, "lane">[] = [];
        for (const task of snapshot.tasks) {
          if (task.zoneId !== zone.id) continue;
          const byDay = new Map<string, ScheduleBlock>();
          for (const block of blocksByTask.get(task.id) ?? []) {
            if (!byDay.has(block.date)) byDay.set(block.date, block);
          }
          for (const [date, block] of byDay) {
            const dayIndex = dateList.indexOf(date);
            if (dayIndex >= 0) bars.push({ task, block, dayIndex });
          }
        }
        const packed = packBars(bars);
        list.push({ zone, top, bars: packed.bars, laneCount: packed.laneCount });
      }
    }
    return list;
  }, [snapshot.zones, snapshot.tasks, blocksByTask, dateList]);

  const [dragging, setDragging] = useState<{ task: TaskV2; x: number; y: number; moved: boolean } | null>(null);
  const dragRef = useRef<typeof dragging>(null);
  dragRef.current = dragging;

  const beginDrag = (event: ReactPointerEvent<HTMLDivElement>, task: TaskV2) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    let moved = false;
    const onMove = (moveEvent: PointerEvent) => {
      if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) > 5) moved = true;
      setDragging({ task, x: moveEvent.clientX, y: moveEvent.clientY, moved });
    };
    const onUp = (upEvent: PointerEvent) => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      setDragging(null);
      if (!moved) {
        onEditTask(task);
        return;
      }
      const element = document.elementFromPoint(upEvent.clientX, upEvent.clientY) as HTMLElement | null;
      const row = element?.closest<HTMLElement>(".gantt-project-row");
      const zoneId = row?.dataset.zoneId;
      if (zoneId && zoneId !== task.zoneId) {
        onMoveTask(task, zoneId);
      }
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
  };

  const today = todayISO();

  return (
    <div className="gd-wrap">
      <div className="gd-scroll">
        <div className="gd-content" style={{ width: 190 + dateList.length * DAY_W }}>
          <div className="gd-header">
            <div className="gd-corner">项目 / 日期</div>
            <div className="gd-days">
              {dateList.map((date) => (
                <div key={date} className={`gd-day ${date === today ? "is-today" : ""}`} style={{ width: DAY_W }}>
                  <span>{date.slice(5).replace("-", "/")}</span>
                  <small>{weekdayCN(parseISO(date))}</small>
                </div>
              ))}
            </div>
          </div>

          <div className="gd-body">
            {rows.map(({ zone, top, bars, laneCount }) => (
              <div
                key={zone.id}
                className="gantt-project-row"
                data-zone-id={zone.id}
                style={{ height: laneCount * ROW_H }}
              >
                <div className="gd-label">
                  <span className="gd-dot" style={{ background: zone.color }} />
                  <div>
                    <strong>{zone.name}</strong>
                    <small>{top.id === zone.id ? "项目" : top.name}</small>
                  </div>
                </div>
                <div className="gd-track" style={{ width: dateList.length * DAY_W }}>
                  {dateList.map((date, index) => (
                    <span
                      key={date}
                      className={`gd-grid-col ${date === today ? "is-today" : ""}`}
                      style={{ left: index * DAY_W, width: DAY_W }}
                    />
                  ))}
                  {bars.map(({ task, block, dayIndex, lane }) => (
                    <div
                      key={`${task.id}-${block.id}`}
                      className="gd-task"
                      style={{
                        left: dayIndex * DAY_W + 4,
                        top: lane * ROW_H + 6,
                        width: DAY_W - 8,
                        background: zone.color,
                        color: isDark(zone.color) ? "#fff" : "#2b251d",
                      } as CSSProperties}
                      title={`${task.title}${task.note ? `\n${task.note}` : ""}`}
                      onPointerDown={(event) => beginDrag(event, task)}
                    >
                      <strong>{task.title}</strong>
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {rows.length === 0 && <div className="gd-empty">还没有项目</div>}
          </div>
        </div>
      </div>

      {dragging?.moved && (
        <div className="tt-drag-ghost" style={{ left: dragging.x + 12, top: dragging.y - 12 }}>
          {dragging.task.title}
        </div>
      )}
    </div>
  );
}
