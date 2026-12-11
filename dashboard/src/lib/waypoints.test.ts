import { describe, expect, it } from 'vitest';
import {
  initialWaypointState,
  parseSavedWaypoints,
  waypointReducer,
  waypointStatus,
  type WaypointAction,
  type WaypointState,
} from './waypoints';

const run = (actions: WaypointAction[], start: WaypointState = initialWaypointState) =>
  actions.reduce(waypointReducer, start);

const three = run([
  { type: 'add', lat: 1, lon: 1 },
  { type: 'add', lat: 2, lon: 2 },
  { type: 'add', lat: 3, lon: 3 },
]);

describe('waypointReducer', () => {
  it('adds with unique ids and default names', () => {
    expect(three.items.map((w) => w.name)).toEqual(['Waypoint 1', 'Waypoint 2', 'Waypoint 3']);
    expect(new Set(three.items.map((w) => w.id)).size).toBe(3);
  });

  it('moves a waypoint', () => {
    const s = waypointReducer(three, { type: 'move', id: three.items[1].id, lat: 9, lon: 8 });
    expect(s.items[1]).toMatchObject({ lat: 9, lon: 8, name: 'Waypoint 2' });
    expect(s.items[0]).toBe(three.items[0]);
  });

  it('renumbers default names on delete but keeps custom names', () => {
    let s = waypointReducer(three, { type: 'rename', id: three.items[2].id, name: 'Gate' });
    s = waypointReducer(s, { type: 'remove', id: three.items[0].id });
    expect(s.items.map((w) => w.name)).toEqual(['Waypoint 1', 'Gate']);
  });

  it('reorders up and down, ignoring moves past the ends', () => {
    const [a, b, c] = three.items;
    let s = waypointReducer(three, { type: 'reorder', id: c.id, direction: -1 });
    expect(s.items.map((w) => w.id)).toEqual([a.id, c.id, b.id]);
    expect(s.items.map((w) => w.name)).toEqual(['Waypoint 1', 'Waypoint 2', 'Waypoint 3']);
    expect(s.items[1].lat).toBe(3);
    s = waypointReducer(s, { type: 'reorder', id: a.id, direction: -1 });
    expect(s.items[0].id).toBe(a.id);
  });

  it('never reuses ids after clear', () => {
    const cleared = waypointReducer(three, { type: 'clear' });
    expect(cleared.items).toHaveLength(0);
    const s = waypointReducer(cleared, { type: 'add', lat: 0, lon: 0 });
    expect(three.items.map((w) => w.id)).not.toContain(s.items[0].id);
    expect(s.items[0].name).toBe('Waypoint 1');
  });
});

describe('waypointStatus', () => {
  it('derives done / next / planned', () => {
    expect([0, 1, 2].map((i) => waypointStatus(i, 1))).toEqual(['done', 'next', 'planned']);
    expect([0, 1].map((i) => waypointStatus(i, null))).toEqual(['planned', 'planned']);
    expect([0, 1].map((i) => waypointStatus(i, 2))).toEqual(['done', 'done']);
  });
});

describe('parseSavedWaypoints', () => {
  it('ignores malformed data', () => {
    expect(parseSavedWaypoints('not json').items).toEqual([]);
    expect(parseSavedWaypoints('{"a":1}').items).toEqual([]);
    const s = parseSavedWaypoints('[{"lat":1,"lon":2,"name":"A"},{"lat":"x"},{"lat":3,"lon":4}]');
    expect(s.items.map((w) => w.name)).toEqual(['A', 'Waypoint 2']);
    expect(s.nextId).toBe(3);
  });
});
