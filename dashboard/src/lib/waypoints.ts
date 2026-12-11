/** Waypoint list state and a pure reducer for editing it. */

import type { LatLon } from './geo';

export interface Waypoint extends LatLon {
  id: string;
  name: string;
}

export interface WaypointState {
  items: Waypoint[];
  /** Source of unique ids; never reused within a session. */
  nextId: number;
}

export type WaypointAction =
  | { type: 'add'; lat: number; lon: number }
  | { type: 'move'; id: string; lat: number; lon: number }
  | { type: 'rename'; id: string; name: string }
  | { type: 'remove'; id: string }
  | { type: 'reorder'; id: string; direction: -1 | 1 }
  | { type: 'clear' };

export const initialWaypointState: WaypointState = { items: [], nextId: 1 };

const DEFAULT_NAME = /^Waypoint \d+$/;

export function defaultName(index: number): string {
  return `Waypoint ${index + 1}`;
}

/** Keep default names ("Waypoint n") in step with list position; custom names are kept. */
function renumber(items: Waypoint[]): Waypoint[] {
  return items.map((wp, i) =>
    DEFAULT_NAME.test(wp.name) && wp.name !== defaultName(i) ? { ...wp, name: defaultName(i) } : wp,
  );
}

export function waypointReducer(state: WaypointState, action: WaypointAction): WaypointState {
  switch (action.type) {
    case 'add': {
      const wp: Waypoint = {
        id: `wp${state.nextId}`,
        name: defaultName(state.items.length),
        lat: action.lat,
        lon: action.lon,
      };
      return { items: [...state.items, wp], nextId: state.nextId + 1 };
    }
    case 'move':
      return {
        ...state,
        items: state.items.map((wp) => (wp.id === action.id ? { ...wp, lat: action.lat, lon: action.lon } : wp)),
      };
    case 'rename':
      return {
        ...state,
        items: state.items.map((wp) => (wp.id === action.id ? { ...wp, name: action.name } : wp)),
      };
    case 'remove':
      return { ...state, items: renumber(state.items.filter((wp) => wp.id !== action.id)) };
    case 'reorder': {
      const i = state.items.findIndex((wp) => wp.id === action.id);
      const j = i + action.direction;
      if (i < 0 || j < 0 || j >= state.items.length) return state;
      const items = [...state.items];
      [items[i], items[j]] = [items[j], items[i]];
      return { ...state, items: renumber(items) };
    }
    case 'clear':
      return { ...state, items: [] };
  }
}

export type WaypointStatus = 'done' | 'next' | 'planned';

/**
 * Status of waypoint `index` given how far the mission has got.
 * `activeIndex` is the waypoint the robot is driving to (== total when finished),
 * or null when no mission has started.
 */
export function waypointStatus(index: number, activeIndex: number | null): WaypointStatus {
  if (activeIndex === null) return 'planned';
  if (index < activeIndex) return 'done';
  if (index === activeIndex) return 'next';
  return 'planned';
}

/** Read a saved list, ignoring anything malformed. */
export function parseSavedWaypoints(raw: string | null): WaypointState {
  if (!raw) return initialWaypointState;
  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data)) return initialWaypointState;
    const items: Waypoint[] = [];
    for (const d of data) {
      if (d && typeof d === 'object') {
        const o = d as Record<string, unknown>;
        if (typeof o.lat === 'number' && typeof o.lon === 'number') {
          items.push({
            id: `wp${items.length + 1}`,
            name: typeof o.name === 'string' && o.name.trim() ? o.name : defaultName(items.length),
            lat: o.lat,
            lon: o.lon,
          });
        }
      }
    }
    return { items, nextId: items.length + 1 };
  } catch {
    return initialWaypointState;
  }
}
