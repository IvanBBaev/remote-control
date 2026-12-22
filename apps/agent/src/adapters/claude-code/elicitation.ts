import { z } from 'zod';

const label = z.string().trim().min(1).max(256);
const metadata = { title: label.optional(), description: z.string().max(2048).optional() };
const field = z.discriminatedUnion('type', [
  z.strictObject({
    ...metadata,
    type: z.literal('string'),
    enum: z.array(z.string().max(1024)).min(1).max(100).optional(),
  }),
  z.strictObject({ ...metadata, type: z.literal('boolean') }),
  z.strictObject({ ...metadata, type: z.literal('number') }),
  z.strictObject({ ...metadata, type: z.literal('integer') }),
]);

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
const schema = z
  .strictObject({
    type: z.literal('object'),
    properties: safeKeys.pipe(z.record(z.string(), field)),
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
const hook = z.object({
  hook_event_name: z.literal('Elicitation'),
  mode: z.literal('form').optional(),
  url: z.never().optional(),
  mcp_server_name: label,
  message: z.string().trim().min(1).max(4096),
  requested_schema: schema,
});

type Form = Pick<z.infer<typeof hook>, 'mcp_server_name' | 'message' | 'requested_schema'>;
type Reply =
  | { action: 'cancel' | 'decline' }
  | { action: 'accept'; content: Record<string, string | number | boolean> };

function validate(form: Form, raw: unknown): Reply {
  const { properties, required = [] } = form.requested_schema;
  const shape: Record<string, z.ZodType<string | number | boolean | undefined>> = {};
  for (const [name, item] of Object.entries(properties)) {
    let value: z.ZodType<string | number | boolean>;
    switch (item.type) {
      case 'string':
        value = item.enum ? z.enum(item.enum) : z.string().max(8192);
        break;
      case 'number':
        value = z.number();
        break;
      case 'integer':
        value = z.int();
        break;
      case 'boolean':
        value = z.boolean();
        break;
    }
    shape[name] = required.includes(name) ? value : value.optional();
  }
  const parsed = safeKeys.pipe(z.strictObject(shape)).safeParse(raw);
  if (!parsed.success) return { action: 'decline' };
  const content: Record<string, string | number | boolean> = {};
  for (const [name, value] of Object.entries(parsed.data))
    if (value !== undefined) content[name] = value;
  return { action: 'accept', content };
}

function output(reply: Reply) {
  return { hookSpecificOutput: { hookEventName: 'Elicitation' as const, ...reply } };
}

/** The caller supplies the remaining hook budget, including time to flush stdout. */
export async function forwardElicitation(
  raw: unknown,
  remainingMs: number,
  ask: (form: Form, signal: AbortSignal) => Promise<Reply>,
) {
  const started = performance.now();
  const parsed = hook.safeParse(raw);
  if (!parsed.success) return output({ action: 'decline' });
  const wait = remainingMs - 1000 - Math.floor(performance.now() - started);
  if (!Number.isSafeInteger(wait) || wait <= 0 || wait > 2147483647)
    return output({ action: 'cancel' });
  const controller = new AbortController();
  const { mcp_server_name, message, requested_schema } = parsed.data;
  const form = { mcp_server_name, message, requested_schema };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<Reply>((resolve) => {
    timer = setTimeout(() => resolve({ action: 'cancel' }), wait);
  });
  try {
    const reply = await Promise.race([deadline, ask(structuredClone(form), controller.signal)]);
    if (performance.now() - started >= remainingMs - 1000) return output({ action: 'cancel' });
    if (reply.action === 'accept') return output(validate(form, reply.content));
    return output({ action: reply.action === 'decline' ? 'decline' : 'cancel' });
  } catch {
    return output({ action: 'cancel' });
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
