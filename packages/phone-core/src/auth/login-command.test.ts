import { describe, expect, it } from 'vitest';

import { loginCommand } from './login-command.js';

describe('loginCommand (RV-UX-03)', () => {
  it('names the relay origin before the enrolment token', () => {
    const token = `rc-enroll:${'A'.repeat(43)}`;
    expect(loginCommand('https://rc.example.test', token)).toBe(
      `remotectl login --relay https://rc.example.test ${token}`,
    );
  });
});
