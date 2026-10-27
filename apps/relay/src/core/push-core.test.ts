import { createLogger, createMemoryDestination } from '@remote-control/log';
import { describe, expect, it, vi } from 'vitest';

import type { DeviceDirectory, DeviceRecord } from '../ports/device-directory.js';
import type { ApnsPort, PushPort, PushResult } from '../ports/push.js';
import type {
  PushSubscriptionRecord,
  PushSubscriptionStore,
} from '../ports/push-subscription-store.js';
import type { AuditSink, UndeliveredEnvelope } from '../ports/relay-seams.js';
import { createFakeTime } from '../testing/fake-time.js';
import { isKnownPushService } from './push-endpoint.js';
import { AccountQuotas } from './account-quotas.js';
import { PushNotifier, type PushLimits } from './push-notifier.js';
import {
  encodePendingPayload,
  MAX_PUSH_PAYLOAD_BYTES,
  MAX_PUSH_PAYLOAD_WITH_SUMMARY_BYTES,
  MAX_PUSH_TTL_SECONDS,
  pushTopic,
  pushTtlSeconds,
} from './push-payload.js';

const RID = '01900000-0000-7000-8000-000000000001';
const bytes = (text: string) => new TextEncoder().encode(text).length;

describe('encodePendingPayload (D5)', () => {
  it('is exactly {t, rid, dev, exp} and under 200 bytes', () => {
    const json = encodePendingPayload(RID, 'mac-studio', 1_790_000_000_000);
    expect(JSON.parse(json)).toEqual({
      t: 'pending',
      rid: RID,
      dev: 'mac-studio',
      exp: 1_790_000_000_000,
    });
    expect(bytes(json)).toBeLessThan(200);
    expect(JSON.parse(encodePendingPayload(RID, '', null))).toEqual({
      t: 'pending',
      rid: RID,
      dev: '',
      exp: null,
    });
  });

  it('shortens a long or multi-byte device name until the payload fits', () => {
    for (const name of ['m'.repeat(500), '🖥️'.repeat(200), 'Ж'.repeat(150), '"\\'.repeat(100)]) {
      const json = encodePendingPayload(RID, name, 9_999_999_999_999);
      expect(bytes(json)).toBeLessThanOrEqual(MAX_PUSH_PAYLOAD_BYTES);
      const { dev } = JSON.parse(json) as { dev: string };
      expect(dev.endsWith('…')).toBe(true);
      expect(name.startsWith(dev.slice(0, -1))).toBe(true);
    }
  });

  it('copies a sealed summary verbatim, outside the metadata cap and within 3.5 KB', () => {
    const sum = 'A'.repeat(1368);
    const json = encodePendingPayload(RID, 'm'.repeat(500), 9_999_999_999_999, sum);
    const parsed = JSON.parse(json) as { sum: string; dev: string };
    expect(parsed.sum).toBe(sum);
    expect(bytes(encodePendingPayload(RID, parsed.dev, 9_999_999_999_999))).toBeLessThanOrEqual(
      MAX_PUSH_PAYLOAD_BYTES,
    );
    expect(bytes(json)).toBeLessThanOrEqual(MAX_PUSH_PAYLOAD_WITH_SUMMARY_BYTES);
  });

  it('drops the name entirely when even one character does not fit', () => {
    const huge = 'x'.repeat(170);
    expect(JSON.parse(encodePendingPayload(huge, '🖥', null))).toMatchObject({ dev: '' });
  });
});

describe('pushTopic / pushTtlSeconds (D5)', () => {
  it('uses the request id without hyphens as a 32-character topic', () => {
    expect(pushTopic(RID)).toBe('01900000000070008000000000000001');
    expect(pushTopic(RID)).toMatch(/^[A-Za-z0-9_-]{32}$/);
  });

  it('is the remaining lifetime rounded up, capped, and 0 once expired', () => {
    const now = 1_000_000;
    expect(pushTtlSeconds(now + 299_001, now)).toBe(300);
    expect(pushTtlSeconds(now + 1, now)).toBe(1);
    expect(pushTtlSeconds(now, now)).toBe(0);
    expect(pushTtlSeconds(now - 5_000, now)).toBe(0);
    expect(pushTtlSeconds(now + 10 * 3_600_000, now)).toBe(MAX_PUSH_TTL_SECONDS);
    expect(pushTtlSeconds(null, now)).toBe(MAX_PUSH_TTL_SECONDS);
  });
});

describe('isKnownPushService', () => {
  it('accepts the browser push services over https only', () => {
    for (const url of [
      'https://fcm.googleapis.com/fcm/send/abc:def',
      'https://updates.push.services.mozilla.com/wpush/v2/gAAA',
      'https://web.push.apple.com/QOk3',
      'https://wns2-par02p.notify.windows.com/w/?token=x',
    ]) {
      expect(isKnownPushService(url)).toBe(true);
    }
    for (const url of [
      'http://fcm.googleapis.com/fcm/send/abc',
      'https://fcm.googleapis.com:8443/fcm/send/abc',
      'https://user:pw@fcm.googleapis.com/x',
      'https://evil.example/fcm.googleapis.com',
      'https://fcm.googleapis.com.evil.example/x',
      'https://127.0.0.1/push',
      'https://evilpush.apple.com/x',
      'not a url',
      `https://fcm.googleapis.com/${'a'.repeat(2048)}`,
    ]) {
      expect(isKnownPushService(url)).toBe(false);
    }
  });
});

const USER = 'user-1';
const PHONE = 'phone-1';
const AGENT = 'agent-1';

function device(id: string, kind: DeviceRecord['kind'], extra: Partial<DeviceRecord> = {}) {
  return {
    id,
    kind,
    name: kind === 'agent' ? 'mac-studio' : 'Pixel',
    createdAt: 0,
    lastSeenAt: null,
    revokedAt: null,
    ...extra,
  };
}

function setup(
  options: {
    limits?: PushLimits;
    result?: PushResult;
    withoutApns?: boolean;
    quotas?: Pick<AccountQuotas, 'push'>;
  } = {},
) {
  const pushSent = vi.fn<(userId: string, phoneDeviceId: string) => void>();
  const quotaExceeded = vi.fn<AuditSink['quotaExceeded']>();
  const time = createFakeTime();
  const logs = createMemoryDestination();
  const logger = createLogger({ level: 'debug', destination: logs });
  const devices: DeviceRecord[] = [device(AGENT, 'agent'), device(PHONE, 'phone')];
  const listDevices = vi.fn<DeviceDirectory['listDevices']>(() => Promise.resolve(devices));
  const directory = { listDevices } as unknown as DeviceDirectory;
  const subscriptions: PushSubscriptionRecord[] = [
    {
      id: 'sub-1',
      kind: 'webpush',
      deviceId: PHONE,
      endpoint: 'https://fcm.googleapis.com/fcm/send/secret-endpoint-1',
      p256dh: 'BPUB',
      auth: 'AUTH',
      createdAt: 0,
      lastFailureAt: null,
    },
  ];
  const remove = vi.fn<PushSubscriptionStore['remove']>(() => Promise.resolve());
  const markFailure = vi.fn<PushSubscriptionStore['markFailure']>(() => Promise.resolve());
  const correctApnsEnvironment = vi.fn<PushSubscriptionStore['correctApnsEnvironment']>(() =>
    Promise.resolve(),
  );
  const store = {
    correctApnsEnvironment,
    listForDevice: (id: string) =>
      Promise.resolve(subscriptions.filter((row) => row.deviceId === id)),
    remove,
    markFailure,
  } as unknown as PushSubscriptionStore;
  const send = vi.fn<PushPort['send']>(() => Promise.resolve(options.result ?? { kind: 'sent' }));
  const apnsSend = vi.fn<ApnsPort['send']>(() =>
    Promise.resolve(options.result ?? { kind: 'sent' }),
  );
  const notifier = new PushNotifier({
    clock: time.clock,
    timer: time.timer,
    directory,
    store,
    push: { send },
    ...(options.withoutApns === true ? {} : { apns: { send: apnsSend } }),
    logger,
    audit: { pushSent, quotaExceeded },
    ...(options.quotas === undefined ? {} : { quotas: options.quotas }),
    ...(options.limits === undefined ? {} : { limits: options.limits }),
  });
  const request = (n: number, extra: Partial<UndeliveredEnvelope> = {}): UndeliveredEnvelope => ({
    envelopeId: `01900000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`,
    userId: USER,
    from: AGENT,
    to: PHONE,
    cls: 'request',
    expiresAt: time.clock.now() + 120_000,
    ...extra,
  });
  return {
    time,
    logs,
    devices,
    listDevices,
    subscriptions,
    remove,
    markFailure,
    correctApnsEnvironment,
    send,
    apnsSend,
    notifier,
    request,
    pushSent,
    quotaExceeded,
  };
}

const APNS_TOKEN = 'ab'.repeat(32);

describe('PushNotifier with APNs subscriptions (M4-05, D5)', () => {
  function withApns(options: Parameters<typeof setup>[0] = {}) {
    const context = setup(options);
    context.subscriptions.push(
      {
        id: 'sub-apns',
        kind: 'apns',
        deviceId: PHONE,
        endpoint: APNS_TOKEN,
        environment: 'sandbox',
        createdAt: 0,
        lastFailureAt: null,
      },
      {
        id: 'sub-activity',
        kind: 'apns_activity',
        deviceId: PHONE,
        endpoint: 'cd'.repeat(32),
        environment: 'sandbox',
        createdAt: 0,
        lastFailureAt: null,
      },
    );
    return context;
  }

  it('retries only the failed transport and audits a mixed delivery once', async () => {
    const { notifier, send, apnsSend, request, time, pushSent } = withApns();
    apnsSend.mockResolvedValueOnce({ kind: 'failed', status: 503 });
    notifier.undelivered(request(1));
    await vi.waitFor(() => expect(time.pending).toBe(1));
    time.advance(3000);
    await notifier.idle();
    expect(send).toHaveBeenCalledOnce();
    expect(apnsSend).toHaveBeenCalledTimes(2);
    expect(pushSent).toHaveBeenCalledOnce();
  });

  it('stores the corrected APNs environment only after successful delivery', async () => {
    const { notifier, apnsSend, request, subscriptions, correctApnsEnvironment, remove } =
      withApns();
    const corrected = { kind: 'sent', correctedEnvironment: 'production' } as const;
    apnsSend.mockResolvedValueOnce(corrected);
    notifier.undelivered(request(1));
    await notifier.idle();
    expect(correctApnsEnvironment).toHaveBeenCalledExactlyOnceWith(
      subscriptions.find((row) => row.kind === 'apns'),
      'production',
    );
    expect(remove).not.toHaveBeenCalled();
  });

  it('sends a metadata-only alert to the app token and Web Push to the PWA', async () => {
    const { notifier, send, apnsSend, request, logs, time } = withApns();
    const envelope = { ...request(1), pushBlob: 'U0VBTEVE' };
    notifier.undelivered(envelope);
    await notifier.idle();
    expect(send).toHaveBeenCalledTimes(1);
    expect(apnsSend).toHaveBeenCalledTimes(1);
    const [target, message] = apnsSend.mock.calls[0]!;
    expect(target).toEqual({ token: APNS_TOKEN, environment: 'sandbox' });
    expect(message.collapseId).toBe(envelope.envelopeId);
    expect(message.expiration).toBe(Math.floor(time.clock.now() / 1000) + 120);
    expect(JSON.parse(message.payload)).toEqual({
      aps: {
        alert: { title: 'Approval needed on mac-studio', body: 'Tap to review.' },
        sound: 'default',
        category: 'rc.review-only',
        'mutable-content': 1,
        'interruption-level': 'time-sensitive',
        'thread-id': AGENT,
      },
      rc: {
        t: 'pending',
        rid: envelope.envelopeId,
        dev: 'mac-studio',
        exp: time.clock.now() + 120_000,
        sum: 'U0VBTEVE',
      },
    });
    const lines = logs.lines().join('\n');
    expect(lines).toContain('"kind":"apns"');
    expect(lines).not.toContain(APNS_TOKEN);
    expect(lines).not.toContain('U0VBTEVE');
  });

  it('never alerts a Live Activity token', async () => {
    const { notifier, apnsSend, request } = withApns();
    notifier.undelivered(request(1));
    await notifier.idle();
    expect(apnsSend.mock.calls.map(([target]) => target.token)).toEqual([APNS_TOKEN]);
  });

  it('deletes a gone token and skips APNs rows when APNs is not configured', async () => {
    const gone = withApns({ result: { kind: 'gone' } });
    gone.notifier.undelivered(gone.request(1));
    await gone.notifier.idle();
    expect(gone.remove.mock.calls.map(([id]) => id).sort()).toEqual(['sub-1', 'sub-apns']);

    const off = withApns({ withoutApns: true });
    off.notifier.undelivered(off.request(1));
    await off.notifier.idle();
    expect(off.apnsSend).not.toHaveBeenCalled();
    expect(off.send).toHaveBeenCalledTimes(1);
    expect(off.remove).not.toHaveBeenCalled();
  });
});

describe('PushNotifier (M0-12, D4, D5)', () => {
  it('stops pushing past the account hourly quota and audits it once (P-5)', async () => {
    const time = createFakeTime();
    const quotas = new AccountQuotas(time.clock, {
      bytesPerDay: 1,
      pendingPerMachine: 1,
      commandsPerHour: 1,
      pushPerHour: 2,
    });
    const h = setup({ quotas });
    for (const n of [1, 2, 3, 4]) h.notifier.undelivered(h.request(n));
    await h.notifier.idle();
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(h.quotaExceeded.mock.calls).toEqual([[USER, PHONE, 'push']]);
    expect(h.logs.lines().join('\n')).toContain('"why":"quota"');
  });

  it('writes one push_sent audit row per notified phone, none when nothing was sent (M1-13)', async () => {
    const sent = setup();
    sent.subscriptions.push({ ...sent.subscriptions[0]!, id: 'sub-2' });
    sent.send.mockResolvedValueOnce({ kind: 'gone' });
    sent.notifier.undelivered(sent.request(1));
    await sent.notifier.idle();
    expect(sent.pushSent.mock.calls).toEqual([[USER, PHONE]]);

    const failed = setup({ result: { kind: 'failed', status: 500 } });
    failed.notifier.undelivered(failed.request(1));
    await vi.waitFor(() => expect(failed.time.pending).toBe(1));
    failed.time.advance(3000);
    await failed.notifier.idle();
    expect(failed.pushSent).not.toHaveBeenCalled();
  });

  it('pushes metadata only to every subscription of an offline phone', async () => {
    const { notifier, send, subscriptions, request, logs, time } = setup();
    subscriptions.push({
      ...subscriptions[0]!,
      id: 'sub-2',
      endpoint: 'https://web.push.apple.com/secret-2',
    });
    const envelope = request(1);
    notifier.undelivered(envelope);
    await notifier.idle();
    expect(send).toHaveBeenCalledTimes(2);
    const [target, message] = send.mock.calls[0]!;
    expect(target).toBe(subscriptions[0]);
    expect(message).toEqual({
      payload: JSON.stringify({
        t: 'pending',
        rid: envelope.envelopeId,
        dev: 'mac-studio',
        exp: time.clock.now() + 120_000,
      }),
      topic: pushTopic(envelope.envelopeId),
      ttlSeconds: 120,
      urgency: 'high',
    });
    const lines = logs.lines().join('\n');
    expect(lines).toContain('"event":"push_sent"');
    expect(lines).not.toContain('secret-endpoint');
    expect(lines).not.toContain('BPUB');
  });

  it('does not block the caller: the push runs after undelivered() returns', async () => {
    const { notifier, send, request } = setup();
    let release!: (result: PushResult) => void;
    send.mockImplementation(() => new Promise((resolve) => (release = resolve)));
    expect(notifier.undelivered(request(1))).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    release({ kind: 'sent' });
    await notifier.idle();
  });

  it('carries the sealed summary to the push, for offline and unacked requests alike (D5)', async () => {
    const { notifier, send, request, logs } = setup();
    notifier.undelivered({ ...request(1), pushBlob: 'U0VBTEVELTE=' });
    notifier.unacked({ ...request(2), watch: true, pushBlob: 'U0VBTEVELTI=' });
    await notifier.idle();
    const sums = send.mock.calls.map(
      ([, message]) => (JSON.parse(message.payload) as { sum: string }).sum,
    );
    expect(sums.sort()).toEqual(['U0VBTEVELTE=', 'U0VBTEVELTI=']);
    // The relay never logs the blob (I3).
    expect(logs.lines().join('\n')).not.toContain('U0VBTEVE');
  });

  it('pushes for an unacked watched delivery and ignores unwatched ones', async () => {
    const { notifier, send, request } = setup();
    notifier.unacked({ ...request(1), watch: false });
    notifier.unacked({ ...request(2), watch: true });
    await notifier.idle();
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(send.mock.calls[0]![1].payload)).toMatchObject({
      rid: request(2).envelopeId,
    });
  });

  it('ignores other classes, expired requests and targets that are not live phones', async () => {
    const { notifier, send, request, devices, logs } = setup();
    for (const cls of ['reply', 'command', 'event', 'control'] as const) {
      notifier.undelivered(request(1, { cls }));
    }
    notifier.undelivered(request(2, { expiresAt: 0 }));
    notifier.undelivered(request(3, { to: AGENT }));
    notifier.undelivered(request(4, { to: 'unknown' }));
    devices[1] = device(PHONE, 'phone', { revokedAt: 1 });
    notifier.undelivered(request(5));
    await notifier.idle();
    expect(send).not.toHaveBeenCalled();
    expect(logs.lines().join('\n')).toContain('"why":"expired"');
  });

  it('logs and skips a phone without subscriptions; a missing sender name is empty', async () => {
    const { notifier, send, request, subscriptions, logs } = setup();
    subscriptions.length = 0;
    notifier.undelivered(request(1));
    await notifier.idle();
    expect(send).not.toHaveBeenCalled();
    expect(logs.lines().join('\n')).toContain('"why":"no_subscription"');

    const second = setup();
    second.notifier.undelivered(second.request(2, { from: 'gone-agent', expiresAt: null }));
    await second.notifier.idle();
    const message = second.send.mock.calls[0]![1];
    expect(JSON.parse(message.payload)).toMatchObject({ dev: '', exp: null });
    expect(message.ttlSeconds).toBe(3600);
  });

  it('a failed 503 send retries once and the rid budget stays unspent until sent', async () => {
    const { notifier, send, request, time, pushSent } = setup();
    send.mockResolvedValueOnce({ kind: 'failed', status: 503 });
    const envelope = request(1);
    notifier.undelivered(envelope);
    notifier.unacked({ ...envelope, watch: true });
    await vi.waitFor(() => expect(time.pending).toBe(1));
    time.advance(2999);
    notifier.undelivered(envelope);
    expect(send).toHaveBeenCalledTimes(1);
    expect(pushSent).not.toHaveBeenCalled();
    time.advance(1);
    await notifier.idle();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]?.[1].ttlSeconds).toBe(117);
    expect(pushSent).toHaveBeenCalledExactlyOnceWith(USER, PHONE);
    notifier.undelivered(envelope);
    await notifier.idle();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('charges the account push quota once for a push and its retry (P-5)', async () => {
    const push = vi.fn<AccountQuotas['push']>(() => ({ ok: true }));
    const { notifier, send, request, time } = setup({ quotas: { push } });
    send.mockResolvedValueOnce({ kind: 'failed', status: 503 });
    notifier.undelivered(request(1));
    await vi.waitFor(() => expect(time.pending).toBe(1));
    time.advance(3000);
    await notifier.idle();
    expect(send).toHaveBeenCalledTimes(2);
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('two retries never happen for one rid', async () => {
    const { notifier, send, request, time, pushSent } = setup({
      result: { kind: 'failed', status: null },
    });
    const envelope = request(1);
    notifier.undelivered(envelope);
    await vi.waitFor(() => expect(time.pending).toBe(1));
    time.advance(3000);
    await notifier.idle();
    expect(send).toHaveBeenCalledTimes(2);
    expect(time.pending).toBe(0);
    // An explicit resend still has its delivery budget, but cannot create another timer.
    notifier.undelivered(envelope);
    await notifier.idle();
    expect(send).toHaveBeenCalledTimes(3);
    expect(time.pending).toBe(0);
    expect(pushSent).not.toHaveBeenCalled();
    send.mockResolvedValueOnce({ kind: 'sent' });
    notifier.undelivered(envelope);
    await notifier.idle();
    expect(pushSent).toHaveBeenCalledOnce();
  });

  it('applies the device cap to the retry and releases the request after a failed send', async () => {
    const { notifier, send, request, time } = setup({
      limits: { perDevice: { max: 1, windowMs: 5000 }, perRequest: { max: 1, windowMs: 60_000 } },
    });
    send.mockResolvedValueOnce({ kind: 'failed', status: 503 });
    const envelope = request(1);
    notifier.undelivered(envelope);
    await vi.waitFor(() => expect(time.pending).toBe(1));
    time.advance(3000);
    await notifier.idle();
    expect(send).toHaveBeenCalledOnce();
    time.advance(2000);
    notifier.undelivered(envelope);
    await notifier.idle();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('keeps the final budget spent when cleanup of a gone subscription fails', async () => {
    const { notifier, remove, request, send, logs } = setup({ result: { kind: 'gone' } });
    remove.mockRejectedValueOnce(new Error('private details'));
    notifier.undelivered(request(1));
    await notifier.idle();
    notifier.undelivered(request(1));
    await notifier.idle();
    expect(send).toHaveBeenCalledOnce();
    expect(logs.lines().join(' ')).toContain('push_error');
    expect(logs.lines().join(' ')).not.toContain('private details');
  });

  it('never retries permanent failures or sends after the request deadline', async () => {
    const { notifier, send, request, time } = setup();
    send.mockResolvedValueOnce({ kind: 'failed', status: 403 });
    send.mockResolvedValueOnce({ kind: 'failed', status: 503 });
    notifier.undelivered(request(1));
    await notifier.idle();
    notifier.undelivered(request(2, { expiresAt: time.clock.now() + 3000 }));
    await notifier.idle();
    expect(send).toHaveBeenCalledTimes(2);
    expect(time.pending).toBe(0);
  });

  it('rechecks the phone and its subscriptions before a retry', async () => {
    for (const change of ['revoked', 'unsubscribed', 'expired']) {
      const { notifier, send, request, time, devices, subscriptions } = setup();
      send.mockResolvedValueOnce({ kind: 'failed', status: 500 });
      notifier.undelivered(request(1));
      await vi.waitFor(() => expect(time.pending).toBe(1));
      if (change === 'revoked')
        devices[1] = device(PHONE, 'phone', { revokedAt: time.clock.now() });
      if (change === 'unsubscribed') subscriptions.splice(0);
      time.advance(change === 'expired' ? 120_000 : 3000);
      await notifier.idle();
      expect(send).toHaveBeenCalledOnce();
    }
  });

  it('pushes a request once even when it is undelivered, unacked and re-sent', async () => {
    const { notifier, send, request } = setup();
    notifier.undelivered(request(1));
    await notifier.idle();
    notifier.unacked({ ...request(1), watch: true });
    notifier.undelivered(request(1));
    await notifier.idle();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('caps pushes per device and recovers after the window', async () => {
    const limits: PushLimits = {
      perDevice: { max: 3, windowMs: 60_000 },
      perRequest: { max: 1, windowMs: 60_000 },
    };
    const { notifier, send, request, time, logs } = setup({ limits });
    for (let n = 1; n <= 5; n += 1) notifier.undelivered(request(n));
    await notifier.idle();
    expect(send).toHaveBeenCalledTimes(3);
    expect(logs.lines().join('\n')).toContain('"why":"rate_limited"');
    time.advance(60_000);
    notifier.undelivered(request(6));
    await notifier.idle();
    expect(send).toHaveBeenCalledTimes(4);
  });

  it('deletes a subscription the push service reports gone (404/410)', async () => {
    const { notifier, remove, markFailure, request } = setup({ result: { kind: 'gone' } });
    notifier.undelivered(request(1));
    await notifier.idle();
    expect(remove).toHaveBeenCalledWith('sub-1');
    expect(markFailure).not.toHaveBeenCalled();
  });

  it('marks other failures on the subscription and logs the status only', async () => {
    const { notifier, remove, markFailure, request, logs, time } = setup({
      result: { kind: 'failed', status: 429 },
    });
    notifier.undelivered(request(1));
    await vi.waitFor(() => expect(time.pending).toBe(1));
    time.advance(3000);
    await notifier.idle();
    expect(markFailure).toHaveBeenCalledTimes(2);
    expect(markFailure).toHaveBeenCalledWith('sub-1', time.clock.now());
    expect(remove).not.toHaveBeenCalled();
    const lines = logs.lines().join('\n');
    expect(lines).toContain('"status":429');
    expect(lines).not.toContain('secret-endpoint');
  });

  it('swallows and logs errors by class name only', async () => {
    const { notifier, listDevices, request, logs } = setup();
    listDevices.mockRejectedValueOnce(
      new Error('connect failed for https://fcm.googleapis.com/fcm/send/secret-endpoint-1'),
    );
    notifier.undelivered(request(1));
    listDevices.mockRejectedValueOnce('string failure');
    notifier.undelivered(request(2));
    await notifier.idle();
    const lines = logs.lines().join('\n');
    expect(lines).toContain('"event":"push_error"');
    expect(lines).toContain('"err":"Error"');
    expect(lines).toContain('"err":"string"');
    expect(lines).not.toContain('secret-endpoint');
  });
});
