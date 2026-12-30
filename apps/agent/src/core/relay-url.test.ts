import { describe, expect, it } from 'vitest';

import { relayEndpoints, sameRelay } from './relay-url.js';

describe('relayEndpoints', () => {
  it('maps wss to https', () => {
    expect(relayEndpoints('wss://relay.example.com/')).toEqual({
      ws: 'wss://relay.example.com/ws',
      http: 'https://relay.example.com',
      host: 'relay.example.com',
    });
  });

  it('maps loopback ws to http and keeps the port', () => {
    expect(relayEndpoints('ws://127.0.0.1:8080')).toEqual({
      ws: 'ws://127.0.0.1:8080/ws',
      http: 'http://127.0.0.1:8080',
      host: '127.0.0.1:8080',
    });
  });

  it('accepts the https origin login --relay records (RV-UX-02)', () => {
    expect(relayEndpoints('https://r.example')).toEqual({
      ws: 'wss://r.example/ws',
      http: 'https://r.example',
      host: 'r.example',
    });
    expect(relayEndpoints('http://localhost:8787').ws).toBe('ws://localhost:8787/ws');
  });
});

describe('sameRelay (P-4)', () => {
  it('compares origins whatever the scheme family, and accepts a record without a relay', () => {
    expect(sameRelay('https://eu.example', 'wss://eu.example/')).toBe(true);
    expect(sameRelay('https://eu.example', 'https://us.example')).toBe(false);
    expect(sameRelay('http://127.0.0.1:1', 'ws://127.0.0.1:2')).toBe(false);
    expect(sameRelay(undefined, 'https://us.example')).toBe(true);
  });
});
