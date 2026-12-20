import { EventEmitter } from 'node:events';

import { PGlite } from '@electric-sql/pglite';
import { createMemoryDestination } from '@remote-control/log';
import { describe, expect, it, vi } from 'vitest';

import * as apns from './adapters/apns-sender.js';
import { createPgliteDb } from './adapters/pglite-db.js';
import { startServer } from './main.js';
import { MIGRATIONS_DIR } from './package-paths.js';
import type { Db } from './ports/db.js';

describe('startServer', () => {
  it('listens, serves /health and drains to exit 0 on SIGTERM', async () => {
    const signals = new EventEmitter();
    const exit = vi.fn<(code: number) => void>();
    const destination = createMemoryDestination();
    const { app, shutdown } = await startServer({
      env: { RC_HOST: '127.0.0.1', RC_PORT: '0', RC_PUBLIC_DIR: '/nonexistent-rc-public' },
      signals,
      exit,
      destination,
    });

    const address = app.server.address();
    expect(typeof address === 'object' && address !== null && address.port > 0).toBe(true);
    const health = await app.inject('/health');
    expect(health.statusCode).toBe(200);
    expect(health.json()).toMatchObject({ status: 'ok', db: 'disabled', commit: null });
    expect((await app.inject('/api/version')).json()).toMatchObject({ version: '0.0.0' });

    signals.emit('SIGTERM');
    await shutdown('SIGTERM');
    expect(exit).toHaveBeenCalledWith(0);
    expect(destination.lines().some((line) => line.includes('"event":"shutdown_complete"'))).toBe(
      true,
    );
  });

  it('rejects an invalid environment before listening', async () => {
    await expect(
      startServer({ env: { RC_PORT: 'nope' }, signals: new EventEmitter(), exit: vi.fn() }),
    ).rejects.toThrow(/RC_PORT/);
  });

  it('migrates the database before listening and reports it on /health', async () => {
    const client = new PGlite();
    const destination = createMemoryDestination();
    const { app } = await startServer({
      env: { RC_HOST: '127.0.0.1', RC_PORT: '0', RC_PUBLIC_DIR: '/nonexistent-rc-public' },
      signals: new EventEmitter(),
      exit: vi.fn(),
      destination,
      db: createPgliteDb(client, { migrationsFolder: MIGRATIONS_DIR }),
    });
    expect((await app.inject('/health')).json()).toMatchObject({ db: 'ok' });
    const applied = destination.lines().find((line) => line.includes('"migrations_applied"'));
    expect(applied).toContain('"applied":5');
    const users = await client.query('SELECT 1 FROM users');
    expect(users.rows).toEqual([]);
    await app.close();
    expect(client.closed).toBe(true);
  });

  it('warns about push_disabled in production without VAPID or APNs and stays healthy', async () => {
    const destination = createMemoryDestination();
    const { app } = await startServer({
      env: {
        NODE_ENV: 'production',
        RC_DATABASE_URL: 'postgres://h/db',
        RC_HUB: 'local',
        RC_RP_ID: 'rc.example.com',
        RC_ORIGIN: 'https://rc.example.com',
        RC_HOST: '127.0.0.1',
        RC_PORT: '0',
        RC_LOG_LEVEL: 'warn',
      },
      signals: new EventEmitter(),
      exit: vi.fn(),
      destination,
      db: createPgliteDb(new PGlite(), { migrationsFolder: MIGRATIONS_DIR }),
    });
    try {
      const health = await app.inject('/health');
      expect(health.statusCode).toBe(200);
      expect(health.json()).toMatchObject({ push: 'off', status: 'ok' });
      expect(destination.lines().map((line) => JSON.parse(line) as unknown)).toContainEqual(
        expect.objectContaining({ event: 'push_disabled', level: 'warn' }),
      );
    } finally {
      await app.close();
    }
  });

  it('closes the APNs sender when the app closes', async () => {
    const close = vi.fn();
    const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const der = await crypto.subtle.exportKey('pkcs8', keys.privateKey);
    const factory = vi.spyOn(apns, 'createApnsSender').mockReturnValue({ send: vi.fn(), close });
    try {
      const { app } = await startServer({
        env: {
          RC_HOST: '127.0.0.1',
          RC_PORT: '0',
          RC_LOG_LEVEL: 'silent',
          RC_APNS_KEY: `-----BEGIN PRIVATE KEY-----\n${Buffer.from(der).toString('base64')}\n-----END PRIVATE KEY-----`,
          RC_APNS_KEY_ID: 'ABC123DEFG',
          RC_APNS_TEAM_ID: 'TEAM123456',
          RC_APNS_TOPIC: 'com.example.relay',
        },
        signals: new EventEmitter(),
        exit: vi.fn(),
        db: createPgliteDb(new PGlite(), { migrationsFolder: MIGRATIONS_DIR }),
      });
      await app.close();
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      factory.mockRestore();
    }
  });

  it('closes the database and fails the boot when migrating fails', async () => {
    const close = vi.fn(() => Promise.resolve());
    const db = {
      orm: {},
      check: vi.fn(),
      close,
      migrate: () => Promise.reject(new Error('lock timeout')),
    } as unknown as Db;
    await expect(
      startServer({
        env: { RC_PORT: '0', RC_LOG_LEVEL: 'silent' },
        signals: new EventEmitter(),
        exit: vi.fn(),
        db,
      }),
    ).rejects.toThrow('lock timeout');
    expect(close).toHaveBeenCalledTimes(1);
  });
});
