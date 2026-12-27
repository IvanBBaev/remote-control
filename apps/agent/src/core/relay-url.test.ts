import { describe, expect, it } from 'vitest';

import { relayEndpoints } from './relay-url.js';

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
