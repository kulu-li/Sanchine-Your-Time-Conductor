import type { Zone } from "../types";

export interface TaskV2 {
  id: string;
  zoneId: string;
  title: string;
  done: boolean;
  note: string;
  order: number;
  createdAt: number;
  updatedAt: number;
}

export interface ScheduleBlock {
  id: string;
  taskId: string;
  date: string;
  startPeriod: number;
  endPeriod: number;
}

export interface CourseSession {
  id: string;
  name: string;
  teacher: string;
  location: string;
  note: string;
  date: string;
  startPeriod: number;
  endPeriod: number;
  createdAt: number;
  updatedAt: number;
}

export interface SnapshotV2 {
  schemaVersion: 2;
  revision: number;
  updatedAt: number;
  initialized: boolean;
  tasks: TaskV2[];
  zones: Zone[];
  scheduleBlocks: ScheduleBlock[];
  courseSessions: CourseSession[];
}
