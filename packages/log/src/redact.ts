/** Value pino writes in place of a redacted field. */
export const REDACT_CENSOR = '[Redacted]';

/**
 * Keys that must never reach a log line (ROADMAP D19, reports 06 §5.5 and 02 §5.6):
 * credentials, message payloads (encrypted or not), push endpoints (capability URLs),
 * WebAuthn material, pairing codes, key material and device tokens.
 */
const SENSITIVE_KEYS = [
  'token',
  'secret',
  'payload',
  'ciphertext',
  'push_endpoint',
  'challenge',
  'pairing_code',
  'password',
  'psk',
  'seed',
  'private_key',
  'privateKey',
  'assertion',
  'signature',
  'authenticator_data',
  'authenticatorData',
  'device_token',
  'deviceToken',
  'apns_token',
  'apnsToken',
  'hook_token',
  'hookToken',
] as const;

/**
 * The pino `redact` path list. D19 lists the `*.<key>` wildcards; pino's `*` matches
 * exactly one level, so the same keys are also listed at the top level of the logged
 * object, where `*.<key>` does not reach.
 */
export const REDACT_PATHS: readonly string[] = Object.freeze([
  'req.headers.authorization',
  'req.headers.cookie',
  ...SENSITIVE_KEYS,
  ...SENSITIVE_KEYS.map((key) => `*.${key}`),
]);
