import { useState } from "react";
import type { CourseSession } from "./types";

interface Props {
  course: CourseSession;
  onSave: (patch: { name: string; teacher: string; location: string; note: string }) => void;
  onDelete: () => void;
  onClose: () => void;
}

export default function CourseEditor({ course, onSave, onDelete, onClose }: Props) {
  const [name, setName] = useState(course.name);
  const [teacher, setTeacher] = useState(course.teacher);
  const [location, setLocation] = useState(course.location);
  const [note, setNote] = useState(course.note);
  const [error, setError] = useState<string | null>(null);

  const save = () => {
    if (!name.trim()) {
      setError("课程名称不能为空");
      return;
    }
    onSave({
      name: name.trim(),
      teacher: teacher.trim(),
      location: location.trim(),
      note: note.slice(0, 4000),
    });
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
        aria-label="编辑课程"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <div className="zm-head">
          <div>
            <div className="zm-kicker">Course</div>
            <h2>编辑本次课程</h2>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">×</button>
        </div>
        <div className="zm-body tt-editor-body">
          <label className="field-label" htmlFor="tt-course-name">课程名称</label>
          <input
            id="tt-course-name"
            className="zm-input"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              if (error) setError(null);
            }}
            maxLength={120}
            autoFocus
          />

          <div className="tt-course-fields">
            <div>
              <label className="field-label" htmlFor="tt-course-teacher">授课教师</label>
              <input
                id="tt-course-teacher"
                className="zm-input"
                value={teacher}
                onChange={(event) => setTeacher(event.target.value)}
                maxLength={120}
              />
            </div>
            <div>
              <label className="field-label" htmlFor="tt-course-location">授课地点</label>
              <input
                id="tt-course-location"
                className="zm-input"
                value={location}
                onChange={(event) => setLocation(event.target.value)}
                maxLength={120}
              />
            </div>
          </div>

          <label className="field-label" htmlFor="tt-course-note">备注</label>
          <textarea
            id="tt-course-note"
            className="zm-input tt-note"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="可留空"
            maxLength={4000}
          />

          {error && <div className="zm-error">{error}</div>}

          <div className="tt-editor-actions">
            <button
              className="btn-ghost tt-delete"
              onClick={() => {
                if (window.confirm("删除本次课程？其他周的课程不会受影响。")) onDelete();
              }}
            >
              删除本次
            </button>
            <span className="tt-editor-spacer" />
            <button className="btn-ghost" onClick={onClose}>取消</button>
            <button className="btn-primary" onClick={save}>保存</button>
          </div>
        </div>
      </div>
    </div>
  );
}
