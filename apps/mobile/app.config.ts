import type { ExpoConfig } from 'expo/config';

/** Keep the native entitlement and the relay registration on the same APNs service. */
export default function configure({ config }: { config: ExpoConfig }): ExpoConfig {
  const mode: unknown = process.env['APS_ENV'] ?? 'development';
  if (mode !== 'development' && mode !== 'production') {
    throw new Error('APS_ENV must be development or production');
  }
  return {
    ...config,
    plugins: [...(config.plugins ?? []), ['expo-notifications', { mode }]],
    extra: { ...config.extra, apsEnvironment: mode },
  };
}
