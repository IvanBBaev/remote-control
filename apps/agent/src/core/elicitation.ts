import type { AnswerPayload, QuestionItem } from '@remote-control/protocol';
import { MAX_OPTIONS, MIN_OPTIONS } from '@remote-control/protocol';
import { z } from 'zod';

/** The hook event of an MCP server's form; also the tool name a held form is stored under. */
export const ELICITATION = 'Elicitation';

/**
 * Choices that stand for a whole-form or empty answer. A typed value arrives as `other`,
 * so it cannot be mistaken for one.
 */
export const LEAVE_EMPTY = 'Leave empty';
export const DECLINE_FORM = 'Decline this form';
export const CANCEL_FORM = 'Cancel this form';

const label = z.string().trim().min(1).max(256);
const length = z.int().nonnegative().optional();
const metadata = {
  title: label.optional(),
  description: z.string().max(2048).optional(),
  // Only a hint for the form's initial value: an empty field is left out, never filled in.
  default: z.unknown().optional(),
};
const range = { minimum: z.number().optional(), maximum: z.number().optional() };
const Field = z.discriminatedUnion('type', [
  z.strictObject({
    ...metadata,
    type: z.literal('string'),
    enum: z.array(z.string().max(1024)).min(1).max(100).optional(),
    minLength: length,
    maxLength: length,
  }),
  z.strictObject({ ...metadata, type: z.literal('boolean') }),
  z.strictObject({ ...metadata, ...range, type: z.literal('number') }),
  z.strictObject({ ...metadata, ...range, type: z.literal('integer') }),
]);
type Field = z.infer<typeof Field>;

const key = z
  .string()
  .min(1)
  .max(128)
  .refine(
    (name) =>
      name.trim() === name && !Object.hasOwn(Object.prototype, name) && name !== 'prototype',
  );
// Reject reserved keys before record parsing can silently drop them.
const safeKeys = z
  .unknown()
  .refine(
    (value) =>
      typeof value === 'object' &&
      value !== null &&
      Object.keys(value).length <= 32 &&
      Object.keys(value).every((name) => key.safeParse(name).success),
  );
const Schema = z
  .strictObject({
    $schema: z.string().optional(),
    type: z.literal('object'),
    properties: safeKeys.pipe(z.record(z.string(), Field)),
    required: z.array(key).max(32).optional(),
    additionalProperties: z.literal(false).optional(),
  })
  .refine(({ properties, required = [] }) => {
    const size = Object.keys(properties).length;
    return (
      size > 0 &&
      new Set(required).size === required.length &&
      required.every((name) => Object.hasOwn(properties, name))
    );
  });
const Form = z.object({
  mcp_server_name: label,
  message: z.string().trim().min(1).max(4096),
  requested_schema: Schema,
});
type Form = z.infer<typeof Form>;

export type ElicitationValue = string | number | boolean;
export type ElicitationReply =
  | { readonly action: 'cancel' | 'decline' }
  | { readonly action: 'accept'; readonly content: Readonly<Record<string, ElicitationValue>> };

/** The `Elicitation` hook output for a reply. */
export function elicitationOutput(reply: ElicitationReply): Readonly<Record<string, unknown>> {
  return { hookSpecificOutput: { hookEventName: ELICITATION, ...reply } };
}

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const PRIMITIVES: ReadonlySet<unknown> = new Set(['string', 'number', 'integer', 'boolean']);

/**
 * What the agent refuses by itself (V3-A06): URL mode, which must never open from a phone,
 * and a form with a field that is not a primitive, which MCP does not allow.
 */
export function mustDecline(input: Readonly<Record<string, unknown>>): boolean {
  if (input['mode'] === 'url' || input['url'] !== undefined) return true;
  const schema = input['requested_schema'];
  const properties = isObject(schema) ? schema['properties'] : undefined;
  return (
    isObject(properties) &&
    Object.values(properties).some((field) => !isObject(field) || !PRIMITIVES.has(field['type']))
  );
}

/**
 * The hook input as a held request: the server, message and schema become the tool input,
 * so the fingerprint and the D7 request hash cover the exact form the phone answers.
 */
export function heldElicitation<T extends Readonly<Record<string, unknown>>>(input: T) {
  return {
    ...input,
    tool_name: ELICITATION,
    tool_input: {
      mcp_server_name: input['mcp_server_name'] ?? null,
      message: input['message'] ?? null,
      requested_schema: input['requested_schema'] ?? null,
    },
  };
}

interface FormField {
  readonly name: string;
  readonly field: Field;
  readonly required: boolean;
  /** Offered values by label; `undefined` = the value is typed under "Other". */
  readonly choices: ReadonlyMap<string, ElicitationValue> | undefined;
}

function choicesOf(field: Field, required: boolean): FormField['choices'] {
  if (field.type === 'boolean') {
    return new Map([
      ['Yes', true],
      ['No', false],
    ]);
  }
  if (field.type !== 'string' || field.enum === undefined) return undefined;
  const values = new Map(field.enum.map((value) => [value, value]));
  const options = values.size + (required ? 0 : 1);
  const fits =
    values.size === field.enum.length &&
    options >= MIN_OPTIONS &&
    options <= MAX_OPTIONS &&
    field.enum.every((value) => value.trim() !== '' && value.length <= 200) &&
    !values.has(LEAVE_EMPTY);
  return fits ? values : undefined;
}

function formFields({ requested_schema: { properties, required = [] } }: Form): FormField[] {
  return Object.entries(properties).map(([name, field]) => ({
    name,
    field,
    required: required.includes(name),
    choices: choicesOf(field, required.includes(name)),
  }));
}

function typedHint(field: Field): string {
  if (field.type === 'string' && field.enum !== undefined) {
    return `Type one of these under Other: ${field.enum.join(', ')}`;
  }
  const kind = { string: 'the text', boolean: '', number: 'a number', integer: 'a whole number' };
  return `Type ${kind[field.type]} under Other.`;
}

function optionLabels({ choices, required }: FormField): readonly string[] {
  if (choices !== undefined)
    return required ? [...choices.keys()] : [...choices.keys(), LEAVE_EMPTY];
  return required ? [DECLINE_FORM, CANCEL_FORM] : [LEAVE_EMPTY, DECLINE_FORM];
}

/**
 * A held form as phone questions, one per field, headed by the asking server. `undefined`
 * when the form is not one the agent understands; the caller's schema check drops forms
 * that are too long or have too many fields. Both stay with the terminal.
 */
export function elicitationQuestions(toolInput: unknown): readonly QuestionItem[] | undefined {
  const form = Form.safeParse(toolInput);
  if (!form.success) return undefined;
  const { mcp_server_name: server, message } = form.data;
  return formFields(form.data).map((item, index) => {
    const { name, field, required, choices } = item;
    const lines = [
      ...(index === 0 ? [message, ''] : []),
      `${field.title ?? name} (${required ? 'required' : 'optional'})`,
      ...(field.description === undefined ? [] : [field.description]),
      ...(choices === undefined ? [typedHint(field)] : []),
    ];
    return {
      text: lines.join('\n'),
      header: server.slice(0, 200),
      options: optionLabels(item).map((option) => ({ label: option })),
      multi: false,
    };
  });
}

const DECIMAL = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i;

/** A typed value checked against its field; `undefined` when it does not fit. */
function typedValue(field: Field, typed: string): ElicitationValue | undefined {
  if (field.type === 'boolean') return undefined;
  if (field.type === 'string') {
    if (field.enum !== undefined) return field.enum.includes(typed) ? typed : undefined;
    const { minLength = 0, maxLength = Infinity } = field;
    const size = [...typed].length;
    return size >= minLength && size <= maxLength ? typed : undefined;
  }
  if (!DECIMAL.test(typed.trim())) return undefined;
  const value = Number(typed);
  const { minimum = -Infinity, maximum = Infinity } = field;
  const valid = field.type === 'integer' ? Number.isSafeInteger(value) : Number.isFinite(value);
  return valid && value >= minimum && value <= maximum ? value : undefined;
}

/**
 * The phone's answers as the form's typed content. `undefined` when they do not fit the
 * form, so the phone is told and can correct them; the agent never guesses a value.
 */
export function elicitationReply(
  toolInput: unknown,
  { answers }: AnswerPayload,
): ElicitationReply | undefined {
  const form = Form.safeParse(toolInput);
  if (!form.success) return undefined;
  const fields = formFields(form.data);
  if (fields.length !== answers.length) return undefined;
  const content: Record<string, ElicitationValue> = {};
  let refused: 'cancel' | 'decline' | undefined;
  for (const [index, item] of fields.entries()) {
    const { labels, other } = answers[index]!;
    if (labels.length + (other === undefined ? 0 : 1) !== 1) return undefined;
    const picked = labels[0];
    if (picked === undefined) {
      const value = typedValue(item.field, other!);
      if (value === undefined) return undefined;
      content[item.name] = value;
    } else if (!optionLabels(item).includes(picked)) return undefined;
    else if (item.choices?.has(picked) === true) content[item.name] = item.choices.get(picked)!;
    else if (picked === DECLINE_FORM) refused = 'decline';
    else if (picked === CANCEL_FORM) refused ??= 'cancel';
  }
  return refused === undefined ? { action: 'accept', content } : { action: refused };
}
