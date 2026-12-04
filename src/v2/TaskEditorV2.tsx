import { useState } from "react";
import type { Zone } from "../types";
import type { TaskV2 } from "./types";

interface Props {
  task: TaskV2;
  zones: Zone[];
  isNew: boolean;
  onSave: (patch: { title: string; zoneId: string; note: string }) => void;
  onDelete?: () => void;
  onClose: () => void;
}

function leafProjects(zones: Zone[]): Zone[] {
  const parentIds = new Set(zones.map((zone) => zone.parentId).filter(Boolean));
  return zones
    .filter((zone) => !parentIds.has(zone.id))
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
}

export default function TaskEditorV2({ task, zones, isNew, onSave, onDelete, onClose }: Props) {
  const projects = leafProjects(zones);
  const [title, setTitle] = useState(task.title);
  const [zoneId, setZoneId] = useState(
    projects.some((zone) => zone.id === task.zoneId)
      ? task.zoneId
      : projects.find((zone) => zone.id === "other")?.id ?? projects[0]?.id ?? "",
  );
  const [note, setNote] = useState(task.note);
  const [error, setError] = useState<string | null>(null);

  const save = () => {
    if (!title.trim()) {
      setError("任务标题不能为空");
      return;
    }
    if (!zoneId) {
      setError("请选择项目");
      return;
    }
    onSave({ title: title.trim(), zoneId, note: note.slice(0, 4000) });
  };

  return (
    <div
      className="zm-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="zm-panel tt-editor"
        role="dialog"
        aria-modal="true"
        aria-label={isNew ? "新建任务" : "编辑任务"}
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            save();
          }
        }}
      >
        <div className="zm-head">
          <div>
            <div className="zm-kicker">Task</div>
            <h2>{isNew ? "新建任务" : "编辑任务"}</h2>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">×</button>
        </div>

        <div className="zm-body tt-editor-body">
          <label className="field-label" htmlFor="tt-task-title">任务标题</label>
          <input
            id="tt-task-title"
            className="zm-input"
            value={title}
            onChange={(event) => {
              setTitle(event.target.value);
              if (error) setError(null);
            }}
            placeholder="比如：四级听力精练"
            maxLength={200}
            autoFocus
          />

          <label className="field-label" htmlFor="tt-task-project">项目</label>
          <select
            id="tt-task-project"
            className="zm-select"
            value={zoneId}
            onChange={(event) => setZoneId(event.target.value)}
          >
            {projects.map((zone) => (
              <option key={zone.id} value={zone.id}>{zone.name}</option>
            ))}
          </select>

          <label className="field-label" htmlFor="tt-task-note">备注</label>
          <textarea
            id="tt-task-note"
            className="zm-input tt-note"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="补充说明，可留空"
            maxLength={4000}
          />

          {error && <div className="zm-error">{error}</div>}

          <div className="tt-editor-actions">
            {!isNew && onDelete && (
              <button
                className="btn-ghost tt-delete"
                onClick={() => {
                  if (window.confirm("删除这个任务？它所有的日程块都会一起删除。")) onDelete();
                }}
              >
                删除任务
              </button>
            )}
            <span className="tt-editor-spacer" />
            <button className="btn-ghost" onClick={onClose}>取消</button>
            <button className="btn-primary" onClick={save}>保存</button>
          </div>
        </div>
      </div>
    </div>
  );
}
