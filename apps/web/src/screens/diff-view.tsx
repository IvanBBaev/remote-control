import { MAX_DIFF_LINES } from '@remote-control/protocol';
import { memo, useCallback, useEffect, useId, useState } from 'react';
import { useStore } from 'zustand';

import { useAppState } from '../app-state.js';
import { diffKey } from '../realtime/realtime-store.js';

// A changed file's diff (M2-02, 05 W11), fetched only when the file is opened (D21).
// Monospace, no syntax highlighting, long lines scroll sideways inside the block.

export interface DiffHunk {
  readonly header: string;
  readonly lines: readonly string[];
}

/** The hunks of an agent patch: `@@` headers, each followed by its lines. */
export function parseHunks(patch: string): DiffHunk[] {
  const hunks: { header: string; lines: string[] }[] = [];
  const lines = patch.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  for (const line of lines) {
    if (line.startsWith('@@')) hunks.push({ header: line, lines: [] });
    else hunks.at(-1)?.lines.push(line);
  }
  return hunks;
}

function lineClass(line: string): string {
  if (line.startsWith('+')) return 'add';
  if (line.startsWith('-')) return 'del';
  return 'ctx';
}

/** React owns the pre. Its read-only content needs no per-line reconciliation. */
function DiffLines({
  lines,
  headerId,
}: {
  readonly lines: readonly string[];
  readonly headerId: string;
}) {
  const render = useCallback(
    (pre: HTMLPreElement | null) => {
      if (!pre) return;
      pre.replaceChildren();
      // Batch consecutive lines of one kind and treat every patch as plain text.
      for (let start = 0; start < lines.length;) {
        const kind = lineClass(lines[start]!);
        let end = start + 1;
        while (end < lines.length && lineClass(lines[end]!) === kind) end++;
        const span = pre.ownerDocument.createElement('span');
        span.className = kind;
        span.textContent = lines.slice(start, end).join('\n') + '\n';
        pre.appendChild(span);
        start = end;
      }
    },
    [lines],
  );
  // Keyboard users need to focus the scroll container to pan long lines.
  return <pre className="diff" ref={render} tabIndex={0} role="group" aria-labelledby={headerId} />;
}

function Hunk({ hunk }: { readonly hunk: DiffHunk }) {
  const headerId = useId();
  const [open, setOpen] = useState(true);
  return (
    <div className="diff-hunk">
      <button
        id={headerId}
        type="button"
        className="diff-header"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {hunk.header}
      </button>
      {open && <DiffLines lines={hunk.lines} headerId={headerId} />}
    </div>
  );
}

/** Asks for the diff when shown and renders at most `MAX_DIFF_LINES` lines of it. */
export function DiffView(props: {
  readonly machineId: string;
  readonly sessionId: string;
  readonly file: string;
}) {
  const { machineId, sessionId, file } = props;
  const { phone } = useAppState();
  const view = useStore(
    phone.realtime,
    (state) => state.diffs[diffKey(machineId, sessionId, file)],
  );
  const [requested, setRequested] = useState(false);
  const request = useCallback(() => {
    phone.diff(machineId, sessionId, file);
  }, [phone, machineId, sessionId, file]);
  useEffect(() => {
    request();
    setRequested(true);
  }, [request]);
  if (!requested || view?.status === 'loading') {
    return <p className="meta diff-status">Loading the diff…</p>;
  }
  // Completed previews expire from the store even with the file still open.
  // Wait for a tap before fetching another copy.
  if (view === undefined || view.status === 'unavailable' || view.patch === undefined) {
    return (
      <p className="meta diff-status">
        {view === undefined ? 'The preview has been cleared.' : 'The diff is not available.'}{' '}
        <button type="button" className="link" onClick={request}>
          Load diff again
        </button>
      </p>
    );
  }
  return <Patch patch={view.patch} truncated={view.truncated === true} />;
}

// Session updates must not rebuild a large patch or disturb the reader's selection.
const Patch = memo(function Patch({
  patch,
  truncated,
}: {
  readonly patch: string;
  readonly truncated: boolean;
}) {
  const hunks = parseHunks(patch);
  let budget = MAX_DIFF_LINES;
  let hidden = 0;
  const shown: DiffHunk[] = [];
  for (const hunk of hunks) {
    const lines = hunk.lines.slice(0, budget);
    hidden += hunk.lines.length - lines.length;
    budget -= lines.length;
    if (lines.length > 0) shown.push({ header: hunk.header, lines });
  }
  if (shown.length === 0) {
    return (
      <p className="meta diff-status">
        {truncated ? 'The changes were too large to preview.' : 'No changes to show.'}
      </p>
    );
  }
  return (
    <div className="diff-view">
      {truncated && (
        <p className="meta">Only the latest changes are shown. Long lines may be shortened.</p>
      )}
      {shown.map((hunk, index) => (
        <Hunk key={index} hunk={hunk} />
      ))}
      {hidden > 0 && <p className="meta">{hidden} more lines not shown.</p>}
    </div>
  );
});
