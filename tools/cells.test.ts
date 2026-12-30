import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { REGION } from '../.railway/railway.js';

// P-4: `cells.json` lists the relay cells. A cell is one relay with its own database; an
// account lives in one cell. There is no directory service: this file is the list.

interface Cell {
  name: string;
  /** The host name of the relay; null until the cell is deployed. */
  host: string | null;
  region: string;
  status: 'planned' | 'active' | 'full' | 'retired';
}

const file = JSON.parse(readFileSync(new URL('../cells.json', import.meta.url), 'utf8')) as {
  version: number;
  /** The cell a signup gets when it names none. */
  default: string;
  cells: Cell[];
};

describe('cells.json', () => {
  it('has the shape its readers rely on', () => {
    expect(Object.keys(file).sort()).toEqual(['cells', 'default', 'version']);
    expect(file.version).toBe(1);
    for (const cell of file.cells) {
      expect(Object.keys(cell).sort()).toEqual(['host', 'name', 'region', 'status']);
      expect(cell.name).toMatch(/^[a-z][a-z0-9-]{0,15}$/);
      expect(cell.region).not.toBe('');
      expect(['planned', 'active', 'full', 'retired']).toContain(cell.status);
      if (cell.host !== null) expect(new URL(`https://${cell.host}`).host).toBe(cell.host);
    }
  });

  it('names every cell and host once', () => {
    const names = file.cells.map((cell) => cell.name);
    const hosts = file.cells.flatMap((cell) => cell.host ?? []);
    expect(new Set(names).size).toBe(names.length);
    expect(new Set(hosts).size).toBe(hosts.length);
  });

  it('gives a host to every cell that is not planned', () => {
    for (const cell of file.cells) expect(cell.host === null).toBe(cell.status === 'planned');
  });

  it('defaults to the EU cell, in the region the deploy uses', () => {
    expect(file.cells.find((cell) => cell.name === file.default)).toMatchObject({
      name: 'eu',
      region: REGION,
    });
  });
});
