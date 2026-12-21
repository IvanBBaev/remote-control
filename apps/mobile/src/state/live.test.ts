import { expect, it, vi } from 'vitest';
import type { PhoneService } from '@remote-control/phone-core/realtime/phone';
import { fixtureInbox } from '../core/fixtures';
import { failureText, sendDecision, startLivePhone } from './live';

const m = vi.hoisted(() => ({
  os: { OS: 'ios' },
  constants: { expoConfig: { version: '1.2.3' } },
  session: vi.fn(),
  connect: vi.fn(),
  pending: vi.fn(),
  create: vi.fn<(config: { deviceKey(): Promise<unknown> }) => unknown>(),
  publicKey: vi.fn().mockRejectedValue(new Error('missing')),
}));
vi.mock('expo-constants', () => ({ default: m.constants }));
vi.mock('react-native', () => ({ Platform: m.os }));
vi.mock('../adapters/system-random', () => ({ systemRandom: {} }));
vi.mock('../adapters/secure-key-store', () => ({ createSecureKeyStore: () => ({}) }));
vi.mock('../adapters/device-signer', () => ({ nativeDeviceSigner: m }));
vi.mock('../core/realtime-inbox', () => ({ pendingRequestFor: m.pending }));
vi.mock('@remote-control/phone-core/auth/relay-api', () => ({ createRelayApi: () => m }));
vi.mock('@remote-control/phone-core/realtime/phone', () => ({ createPhoneService: m.create }));

it('connects only with a valid session and passes platform and version to the phone', async () => {
  const connection = { origin: 'https://relay.test', token: '<session>' };
  m.create.mockReturnValue(m);
  m.session.mockResolvedValueOnce(null).mockResolvedValueOnce({ userId: 'user' });
  await expect(startLivePhone(connection)).rejects.toThrow('does not accept');
  expect(m.connect).not.toHaveBeenCalled();
  const config = m.create.mock.calls[0]![0];
  expect(config).toMatchObject({ phoneName: 'iPhone', version: '1.2.3' });
  expect(await config.deviceKey()).toBeUndefined();
  m.os.OS = 'android';
  Reflect.deleteProperty(m.constants, 'expoConfig');
  expect((await startLivePhone(connection)).userId).toBe('user');
  expect(m.create.mock.calls[1]![0]).toMatchObject({
    phoneName: 'Android phone',
    version: '0.0.0',
  });
  expect(m.connect).toHaveBeenCalledExactlyOnceWith('user');
});
it('routes decisions, option labels, free text and instructions only to matching live targets', async () => {
  const decide = vi.fn(),
    answer = vi.fn(),
    instruct = vi.fn();
  const [api, web, idle] = fixtureInbox(0).sessions;
  const phone = {
    decide,
    answer,
    instruct,
    realtime: { getState: () => ({ machines: { pc: { deviceId: 'pc', sessions: [api] } } }) },
  } as unknown as PhoneService;
  const offline = { ok: false, failure: 'offline' };
  const sessionId = api!.id;
  const request = { questions: [{ options: [{ label: 'yes' }] }] };
  m.pending.mockReturnValue({ machineId: 'pc', request });
  for (const kind of ['deny', 'allow', 'always'] as const) {
    await sendDecision(phone, api!, { kind, sessionId });
    expect(decide).toHaveBeenCalledWith('pc', request, kind);
  }
  expect(await sendDecision(phone, idle!, { sessionId: idle!.id, kind: 'deny' })).toEqual(offline);
  const reply = { kind: 'answer', sessionId: web!.id } as const;
  expect(await sendDecision(phone, web!, reply)).toEqual(offline);
  expect(await sendDecision(phone, idle!, { ...reply, payload: 'x' })).toEqual(offline);
  await sendDecision(phone, web!, { ...reply, payload: ' yes ' });
  expect(answer).toHaveBeenCalledWith('pc', request, { answers: [{ labels: ['yes'] }] });
  m.pending.mockReturnValue({ machineId: 'pc', request: { questions: [] } });
  await sendDecision(phone, web!, { ...reply, payload: ' other ' });
  expect(answer).toHaveBeenLastCalledWith(
    'pc',
    { questions: [] },
    { answers: [{ labels: [], other: 'other' }] },
  );
  const command = { kind: 'instruct', sessionId, payload: ' run ' } as const;
  expect(await sendDecision(phone, idle!, command)).toEqual(offline);
  expect(await sendDecision(phone, api!, { ...command, payload: ' ' })).toEqual(offline);
  await sendDecision(phone, api!, command);
  expect(instruct).toHaveBeenCalledExactlyOnceWith('pc', sessionId, 'run');
});
it('explains each decision failure', () => {
  for (const [failure, part] of [
    ['re_pair_required', 'Pair'],
    ['cancelled', 'cancelled'],
    ['offline', 'Not connected'],
    ['rate_limited', 'Too many'],
    [{ relay: 'refused' }, 'refused'],
    ['failed', 'Face ID'],
  ] as const) {
    expect(failureText({ ok: false, failure })).toContain(part);
  }
});
