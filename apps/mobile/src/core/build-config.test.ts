import { afterEach, expect, it, vi } from 'vitest';
import configure from '../../app.config';
import profiles from '../../eas.json';
import { apnsEnvironment } from './notifications';

afterEach(() => vi.unstubAllEnvs());

it.each(['development', 'preview', 'production'] as const)(
  'uses the %s profile for both the entitlement and the relay',
  (profile) => {
    const mode = profiles.build[profile].env.APS_ENV;
    vi.stubEnv('APS_ENV', mode);
    const config = configure({
      config: { name: 'App', slug: 'app', plugins: ['expo-router'], extra: { retained: true } },
    });
    expect(config.plugins).toEqual(['expo-router', ['expo-notifications', { mode }]]);
    expect(config.extra?.['retained']).toBe(true);
    expect(apnsEnvironment(config.extra?.['apsEnvironment'])).toBe(
      profile === 'development' ? 'sandbox' : 'production',
    );
  },
);
it('defaults local builds to development and rejects misspelled modes', () => {
  const input = { config: { name: 'App', slug: 'app' } };
  vi.stubEnv('APS_ENV', undefined);
  expect(configure(input).extra?.['apsEnvironment']).toBe('development');
  vi.stubEnv('APS_ENV', 'prod');
  expect(() => configure(input)).toThrow('APS_ENV');
});
