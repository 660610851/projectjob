import type { Dispatch } from 'react';
import type { Waypoint, WaypointAction, WaypointStatus } from '../lib/waypoints';
import { defaultName, waypointStatus } from '../lib/waypoints';
import { ArrowDownIcon, ArrowUpIcon, TrashIcon } from './Icons';

interface Props {
  waypoints: Waypoint[];
  activeIndex: number | null;
  editable: boolean;
  canAddAtRobot: boolean;
  onAddAtRobot: () => void;
  dispatch: Dispatch<WaypointAction>;
}

const STATUS_LABEL: Record<WaypointStatus, string> = { done: 'Done', next: 'Next', planned: 'Planned' };

export function WaypointList({ waypoints, activeIndex, editable, canAddAtRobot, onAddAtRobot, dispatch }: Props) {
  return (
    <section className="card waypoints" aria-labelledby="wp-heading">
      <div className="panel-head">
        <h2 id="wp-heading" className="panel-title">
          Waypoints <span className="num muted">{waypoints.length}</span>
        </h2>
        <div className="panel-actions">
          <button type="button" className="btn btn-small" onClick={onAddAtRobot} disabled={!editable || !canAddAtRobot}>
            Add at robot
          </button>
          <button
            type="button"
            className="btn btn-small"
            onClick={() => dispatch({ type: 'clear' })}
            disabled={!editable || waypoints.length === 0}
          >
            Clear
          </button>
        </div>
      </div>

      {waypoints.length === 0 ? (
        <p className="empty">No waypoints yet. Click the map to add the first one.</p>
      ) : (
        <div className="wp-scroll">
          <ol className="wp-list">
          {waypoints.map((w, i) => {
            const status = waypointStatus(i, activeIndex);
            const label = w.name || defaultName(i);
            return (
              <li key={w.id} className={`wp-row wp-row-${status}`}>
                <span className={`wp-num wp-${status}`} aria-hidden="true">
                  {i + 1}
                </span>
                <div className="wp-main">
                  <label className="visually-hidden" htmlFor={`wp-name-${w.id}`}>
                    Name of waypoint {i + 1}
                  </label>
                  <input
                    id={`wp-name-${w.id}`}
                    className="input wp-name"
                    value={w.name}
                    placeholder={defaultName(i)}
                    onChange={(e) => dispatch({ type: 'rename', id: w.id, name: e.target.value })}
                    onBlur={(e) => {
                      if (e.target.value.trim() === '') dispatch({ type: 'rename', id: w.id, name: defaultName(i) });
                    }}
                    spellCheck={false}
                    autoComplete="off"
                  />
                  <span className="wp-coords num">
                    {w.lat.toFixed(5)}, {w.lon.toFixed(5)}
                  </span>
                </div>
                <span className={`wp-status status-${status}`}>{STATUS_LABEL[status]}</span>
                <div className="wp-actions">
                  <button
                    type="button"
                    className="btn btn-icon"
                    aria-label={`Move ${label} up`}
                    disabled={!editable || i === 0}
                    onClick={() => dispatch({ type: 'reorder', id: w.id, direction: -1 })}
                  >
                    <ArrowUpIcon size={18} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-icon"
                    aria-label={`Move ${label} down`}
                    disabled={!editable || i === waypoints.length - 1}
                    onClick={() => dispatch({ type: 'reorder', id: w.id, direction: 1 })}
                  >
                    <ArrowDownIcon size={18} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-icon btn-danger-quiet"
                    aria-label={`Delete ${label}`}
                    disabled={!editable}
                    onClick={() => dispatch({ type: 'remove', id: w.id })}
                  >
                    <TrashIcon size={18} />
                  </button>
                </div>
              </li>
            );
          })}
          </ol>
        </div>
      )}
    </section>
  );
}
