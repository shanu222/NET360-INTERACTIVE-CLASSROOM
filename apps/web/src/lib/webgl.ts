import { classSize } from '@net360/protocol';
import { lazy, useRef } from 'react';

/** The 3D classroom loads separately, so sign-in and the board appear instantly. */
export const Classroom3D = lazy(() => import('../three/Classroom3D.tsx'));

let cached: boolean | null = null;
/** Whether this device can draw the 3D classroom. */
export function can3d(): boolean {
  if (cached !== null) return cached;
  try {
    const c = document.createElement('canvas');
    cached = Boolean(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    cached = false;
  }
  return cached;
}

/** Phones held upright show the flat board by default (it's larger that way). */
export function prefers3d(): boolean {
  if (!can3d()) return false;
  const portraitPhone = window.innerWidth < 700 && window.innerHeight > window.innerWidth;
  return !portraitPhone;
}

/** Seats the 3D room is set out for: the class size chosen, or more if more students came. */
export function roomStudents(size: number | undefined, people: { seat: number }[]): number {
  let seated = 0;
  for (const p of people) seated = Math.max(seated, p.seat + 1);
  return classSize(size, seated);
}

/** Sizes a round table comes in, so it always looks full rather than half empty. */
const TABLES = [8, 16, 24, 40, 60, 150, 300, 500];

/**
 * How the 3D room is set out: a class has desks for the size the teacher chose;
 * a meeting has a round table that grows as people join (and doesn't shrink
 * again when someone leaves, so the room isn't rebuilt over and over).
 */
export function useRoomPlan(info: { size?: number; kind?: 'meeting' | 'class' } | undefined, people: { seat: number }[]): { students: number; table: boolean } {
  const most = useRef(0);
  if (info?.kind !== 'meeting') return { students: roomStudents(info?.size, people), table: false };
  for (const p of people) most.current = Math.max(most.current, p.seat + 1);
  return { students: TABLES.find((n) => n >= most.current) ?? 500, table: true };
}
