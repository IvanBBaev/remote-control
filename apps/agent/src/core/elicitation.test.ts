import { describe, expect, it } from 'vitest';

import {
  CANCEL_FORM,
  DECLINE_FORM,
  LEAVE_EMPTY,
  elicitationQuestions,
  elicitationReply,
  heldElicitation,
  mustDecline,
} from './elicitation.js';

const properties = {
  region: { type: 'string', enum: ['west', 'east'], title: 'Region' },
  count: { type: 'integer', minimum: 0, maximum: 10 },
  enabled: { type: 'boolean', description: 'Turn it on' },
  note: { type: 'string', minLength: 2, maxLength: 4 },
};
const requested_schema = { type: 'object', properties, required: ['region', 'count'] };
const input = {
  hook_event_name: 'Elicitation',
  session_id: 's1',
  mcp_server_name: 'inventory',
  message: 'Choose settings',
  requested_schema,
};
const toolInput = heldElicitation(input).tool_input;
const single = (field: object, required = true) => ({
  ...toolInput,
  requested_schema: {
    type: 'object',
    properties: { field },
    ...(required ? { required: ['field'] } : {}),
  },
});
const pick = (label: string) => ({ labels: [label] });
const type = (other: string) => ({ labels: [], other });
const reply = (field: object, answer: { labels: string[]; other?: string }, required = true) =>
  elicitationReply(single(field, required), { answers: [answer] });

describe('mustDecline', () => {
  it.each([
    { mode: 'url' },
    { url: 'https://example.invalid' },
    ...[{ type: 'array' }, { type: 'object' }, {}, null].map((extra) => ({
      requested_schema: { ...requested_schema, properties: { ...properties, extra } },
    })),
  ])('declines URL mode and non-primitive fields #%#', (patch) => {
    expect(mustDecline({ ...input, ...patch })).toBe(true);
  });

  it.each([{}, { mode: 'form' }, { requested_schema: undefined }, { requested_schema: {} }])(
    'leaves other input alone #%#',
    (patch) => {
      expect(mustDecline({ ...input, ...patch })).toBe(false);
    },
  );
});

describe('elicitationQuestions', () => {
  it('asks one question per field, headed by the server', () => {
    expect(elicitationQuestions(toolInput)).toEqual([
      {
        text: 'Choose settings\n\nRegion (required)',
        header: 'inventory',
        options: [{ label: 'west' }, { label: 'east' }],
        multi: false,
      },
      {
        text: 'count (required)\nType a whole number under Other.',
        header: 'inventory',
        options: [{ label: DECLINE_FORM }, { label: CANCEL_FORM }],
        multi: false,
      },
      {
        text: 'enabled (optional)\nTurn it on',
        header: 'inventory',
        options: [{ label: 'Yes' }, { label: 'No' }, { label: LEAVE_EMPTY }],
        multi: false,
      },
      {
        text: 'note (optional)\nType the text under Other.',
        header: 'inventory',
        options: [{ label: LEAVE_EMPTY }, { label: DECLINE_FORM }],
        multi: false,
      },
    ]);
  });

  it.each([
    [['a'], true],
    [['a', 'b', 'c', 'd'], false],
    [['a', 'a'], true],
    [['a', ' '], true],
    [['a', LEAVE_EMPTY], true],
  ])('lets an enum that does not fit the options be typed #%#', (values, required) => {
    const [question] = elicitationQuestions(single({ type: 'string', enum: values }, required))!;
    expect(question!.text).toContain(`Type one of these under Other: ${values.join(', ')}`);
  });

  it.each([
    { mcp_server_name: '' },
    { message: null },
    { requested_schema: null },
    { requested_schema: { ...requested_schema, required: ['unknown'] } },
    { requested_schema: { type: 'object', properties: {} } },
    {
      requested_schema: {
        ...requested_schema,
        properties: { ...properties, ['__proto__']: { type: 'string' } },
      },
    },
    {
      requested_schema: {
        ...requested_schema,
        properties: { extra: { type: 'string', pattern: 'abc' } },
        required: [],
      },
    },
  ])('does not show a form it does not understand #%#', (patch) => {
    expect(elicitationQuestions({ ...toolInput, ...patch })).toBeUndefined();
    expect(
      elicitationReply({ ...toolInput, ...patch }, { answers: [pick('west')] }),
    ).toBeUndefined();
  });
});

describe('elicitationReply', () => {
  it('returns typed values and leaves empty fields out', () => {
    expect(
      elicitationReply(toolInput, {
        answers: [pick('east'), type(' 0 '), pick('No'), pick(LEAVE_EMPTY)],
      }),
    ).toEqual({ action: 'accept', content: { region: 'east', count: 0, enabled: false } });
  });

  it('declines or cancels the whole form; decline wins', () => {
    const answer = (count: string, note: string) =>
      elicitationReply(toolInput, {
        answers: [pick('east'), pick(count), pick('Yes'), pick(note)],
      });
    expect(answer(CANCEL_FORM, LEAVE_EMPTY)).toEqual({ action: 'cancel' });
    expect(answer(CANCEL_FORM, DECLINE_FORM)).toEqual({ action: 'decline' });
    expect(answer(DECLINE_FORM, LEAVE_EMPTY)).toEqual({ action: 'decline' });
  });

  it.each([
    [{ type: 'number' }, '-1.5e1', -15],
    [{ type: 'integer', minimum: 1 }, '1', 1],
    [{ type: 'string', maxLength: 1 }, '😀', '😀'],
    [{ type: 'string' }, LEAVE_EMPTY, LEAVE_EMPTY],
    [{ type: 'string', enum: ['only'] }, 'only', 'only'],
  ])('accepts a typed value #%#', (field, typed, value) => {
    expect(reply(field, type(typed))).toEqual({ action: 'accept', content: { field: value } });
  });

  it.each([
    [{ type: 'number' }, '0x10'],
    [{ type: 'number' }, '1e999'],
    [{ type: 'number', maximum: 1 }, '2'],
    [{ type: 'integer', minimum: 1 }, '0'],
    [{ type: 'integer' }, '0.1'],
    [{ type: 'string', minLength: 2 }, 'a'],
    [{ type: 'string', maxLength: 2 }, 'abc'],
    [{ type: 'string', enum: ['only'] }, 'other'],
    [{ type: 'boolean' }, 'true'],
  ])('rejects a typed value that does not fit #%#', (field, typed) => {
    expect(reply(field, type(typed))).toBeUndefined();
  });

  it('rejects unknown, missing or repeated choices and a wrong count', () => {
    const field = { type: 'boolean' };
    expect(reply(field, pick('Maybe'))).toBeUndefined();
    expect(reply(field, pick(LEAVE_EMPTY))).toBeUndefined();
    expect(reply(field, { labels: [] })).toBeUndefined();
    expect(reply(field, { labels: ['Yes', 'No'] })).toBeUndefined();
    expect(reply(field, { labels: ['Yes'], other: 'x' })).toBeUndefined();
    expect(elicitationReply(toolInput, { answers: [pick('east')] })).toBeUndefined();
  });
});
