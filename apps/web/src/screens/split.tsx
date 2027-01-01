import { Link, Outlet } from 'react-router';

import { SessionList } from './session-list.js';
import { useWideLayout } from './use-wide-layout.js';

/**
 * The sessions area (M2-05): on a phone each route is a screen of its own; on a wide
 * screen the sessions list stays on the left and the route's screen fills the right.
 */
export function SessionsSplit() {
  const wide = useWideLayout();
  // Keep the outlet mounted so resizing does not discard drafts or move focus.
  return (
    <div className={wide ? 'split-view' : undefined}>
      {wide && (
        <nav className="split-list" aria-label="Sessions">
          <SessionList />
          <div className="actions">
            <Link className="button primary" to="/new">
              New session
            </Link>
          </div>
        </nav>
      )}
      <div className={wide ? 'split-detail' : undefined}>
        <Outlet />
      </div>
    </div>
  );
}
