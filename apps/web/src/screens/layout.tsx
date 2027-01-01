import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { useStore } from 'zustand';

import { useAppState } from '../app-state.js';

export interface ScreenProps {
  readonly title: string;
  /** Route of the "back" link in the header, when the screen has a parent. */
  readonly back?: string;
  readonly children?: ReactNode;
}

/** One screen: a header with the title (the `<h1>`) and the content below it. */
export function Screen({ title, back, children }: ScreenProps) {
  const { pathname, hash } = useLocation();
  const heading = useRef<HTMLHeadingElement>(null);
  // A live update to a session or request must not steal focus from its controls.
  useEffect(() => {
    heading.current?.focus();
  }, [pathname, hash]);
  return (
    <section className="screen" aria-labelledby="screen-title">
      <header className="screen-header">
        {back !== undefined && (
          <Link className="back" to={back} aria-label="Back">
            ‹
          </Link>
        )}
        <h1 id="screen-title" ref={heading} tabIndex={-1}>
          {title}
        </h1>
      </header>
      <div className="screen-body">{children}</div>
    </section>
  );
}

/** Empty, offline and error states share one look (01 §5.6). */
export function Notice({ children }: { readonly children: ReactNode }) {
  return <p className="notice">{children}</p>;
}

export function ErrorNotice({
  children,
  role = 'alert',
}: {
  readonly children: ReactNode;
  readonly role?: 'alert' | 'status';
}) {
  return (
    <p className="notice error" role={role}>
      {children}
    </p>
  );
}

function UpdatePrompt() {
  const { platform, phone } = useAppState();
  const minimum = useStore(phone.realtime, (state) => state.upgradeRequired);
  const [reload, setReload] = useState<() => void>();
  useEffect(() => platform.watchUpdates?.((apply) => setReload(() => apply)), [platform]);
  if (minimum !== null) {
    const apply = reload ?? platform.reload;
    return (
      <ErrorNotice>
        This version of the app is too old for the relay, which needs {minimum} or newer.{' '}
        {apply && <button onClick={apply}>Reload</button>}
      </ErrorNotice>
    );
  }
  if (!reload) return null;
  return (
    <p className="notice" role="status">
      A new version is available. <button onClick={reload}>Reload</button>
    </p>
  );
}

/** Layout of the signed-in, onboarded app: the screen plus the tab bar. */
export function AppShell() {
  const { pushFailed } = useAppState();
  return (
    <div className="app-shell">
      <main className="app-main">
        <UpdatePrompt />
        {pushFailed && (
          <ErrorNotice role="status">
            Notifications may not arrive. We’ll retry when you return to the app.
          </ErrorNotice>
        )}
        <Outlet />
      </main>
      <nav className="tab-bar" aria-label="Main">
        <NavLink to="/sessions">Sessions</NavLink>
        <NavLink to="/machines">Computers</NavLink>
      </nav>
    </div>
  );
}

/** Layout of the screens shown before onboarding is complete: no tab bar. */
export function BareShell() {
  return (
    <main className="app-main bare">
      <UpdatePrompt />
      <Outlet />
    </main>
  );
}
