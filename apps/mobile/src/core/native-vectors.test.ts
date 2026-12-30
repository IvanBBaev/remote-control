// The TypeScript half of the contracts the Swift extensions read. The Swift half is
// `targets/notification-service/Tests`, which checks the same files.
import { openPushSummary, x25519KeyPairFromPrivateKey } from '@remote-control/crypto';
import { describe, expect, it } from 'vitest';

import pushVectors from '../../../../packages/crypto/test-vectors/push-summary.json';
import keyVectors from '../../test-vectors/shared-keys.json';
import widgetVectors from '../../test-vectors/widget-snapshot.json';
import type { AgentSession } from './model';
import { rawNotificationKey, type SharedNotificationKey } from './notifications';
import { widgetSnapshot } from './widget-snapshot';

const toBase64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));

describe('vectors shared with the Swift targets', () => {
  it('writes the shared notification keys as the notification service reads them', () => {
    const shared = (deviceId: string, fill: number): SharedNotificationKey => ({
      deviceId,
      key: toBase64(new Uint8Array(32).fill(fill)),
    });
    expect(JSON.stringify([shared('other-agent', 3), shared('agent', 4)])).toBe(keyVectors.item);
  });

  it('shares a key that opens the summaries the agent seals', async () => {
    const phone = await x25519KeyPairFromPrivateKey(new Uint8Array(32).fill(1));
    const agent = await x25519KeyPairFromPrivateKey(new Uint8Array(32).fill(2));
    const raw = await rawNotificationKey(phone.privateKey, agent.publicKey);
    const key = await crypto.subtle.importKey('raw', Uint8Array.from(raw), 'AES-GCM', false, [
      'decrypt',
    ]);
    const vector = pushVectors.vectors[0]!;
    const sealed = Uint8Array.from(atob(vector.sealed), (char) => char.charCodeAt(0));
    expect(new TextDecoder().decode(await openPushSummary(key, vector.rid, sealed))).toBe(
      vector.plaintext,
    );
  });

  it('writes the widget snapshot the widgets read, now and at each later time', () => {
    const sessions = widgetVectors.sessions as unknown as readonly AgentSession[];
    const now = widgetSnapshot(sessions, widgetVectors.now, false);
    expect(JSON.stringify(now)).toBe(widgetVectors.snapshot);
    for (const { at, rows, ...counts } of widgetVectors.later) {
      const later = widgetSnapshot(sessions, at, false);
      expect(later).toMatchObject(counts);
      expect(later.nextExpiry).toBe('nextExpiry' in counts ? counts.nextExpiry : undefined);
      expect(later.rows.map(({ id }) => id)).toEqual(rows);
    }
  });
});
