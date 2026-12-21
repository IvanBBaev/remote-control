import { z } from 'zod';

import type { Notification } from '../ports/notify-bus.js';
import { MAX_FRAME_BYTES } from './hub-limits.js';

/** The channel every replica listens on; each also listens on `<base>_<replica id>`. */
export const HUB_CHANNEL = 'rc_hub';
/** Largest notification payload sent; Postgres refuses 8000 bytes and more (03 F24). */
export const MAX_NOTIFY_BYTES = 7_900;
/** Base64 characters per chunk of a frame that does not fit one notification. */
const CHUNK_CHARS = 7_000;
const MAX_CHUNKS = Math.ceil((4 * Math.ceil(MAX_FRAME_BYTES / 3)) / CHUNK_CHARS);
/** Ack ids per notification (ids are UUIDs, ~40 bytes each as JSON). */
export const ACK_IDS_PER_MESSAGE = 128;
/** Partly received frames kept at once; the oldest is dropped beyond this. */
const MAX_PARTIAL_FRAMES = 64;

const identityFields = { u: z.string(), d: z.string() };
const Message = z.discriminatedUnion('t', [
  /**
   * A replica started or re-listened: the others drop what they knew of its devices (its
   * `on`s follow in the same transaction) and reply with their own.
   */
  z.object({ t: z.literal('hello'), r: z.string() }),
  z.object({ t: z.literal('hb'), r: z.string() }),
  /** The replica is shutting down; its devices reconnect elsewhere. */
  z.object({ t: z.literal('bye'), r: z.string() }),
  /** `a`: when the socket attached (relay clock); the later attach of a device wins. */
  z.object({
    t: z.literal('on'),
    r: z.string(),
    ...identityFields,
    k: z.enum(['phone', 'agent']),
    a: z.number().optional(),
  }),
  z.object({ t: z.literal('off'), r: z.string(), ...identityFields }),
  /** A frame for a device of the receiving replica: whole (`x`) or one chunk of it. */
  z.object({
    t: z.literal('tx'),
    r: z.string(),
    ...identityFields,
    x: z.string(),
    c: z.number().int().optional(),
    i: z.number().int().optional(),
    n: z.number().int().optional(),
  }),
  z.object({
    t: z.literal('close'),
    r: z.string(),
    ...identityFields,
    code: z.number().int(),
    why: z.string(),
    /** The attach time of the socket aimed at: a socket attached at another time stays. */
    a: z.number().optional(),
  }),
  z.object({ t: z.literal('ack'), r: z.string(), ...identityFields, ids: z.array(z.string()) }),
]);
export type Message = z.infer<typeof Message>;

interface PartialFrame {
  readonly parts: string[];
  received: number;
}

export function decodeMessage(payload: string): Message {
  return Message.parse(JSON.parse(payload));
}

/** Notification codec for one replica. Incomplete frames stay local to this instance. */
export class HubWire {
  readonly #partial = new Map<string, PartialFrame>();
  #chunkSeq = 0;
  constructor(private readonly replicaId: string) {}

  clear(): void {
    this.#partial.clear();
  }

  decodeFrame(message: Extract<Message, { t: 'tx' }>): string | undefined {
    let text = message.x;
    if (message.c !== undefined || message.i !== undefined || message.n !== undefined) {
      const { i: index, n: total } = message;
      if (
        message.c === undefined ||
        index === undefined ||
        total === undefined ||
        index < 0 ||
        index >= total ||
        total > MAX_CHUNKS ||
        message.x.length > CHUNK_CHARS
      )
        return;
      const key = JSON.stringify([message.r, message.c, message.u, message.d]);
      let partial = this.#partial.get(key);
      if (partial === undefined) {
        if (this.#partial.size >= MAX_PARTIAL_FRAMES) {
          this.#partial.delete(this.#partial.keys().next().value as string);
        }
        partial = { parts: new Array<string>(total), received: 0 };
        this.#partial.set(key, partial);
      }
      if (partial.parts.length !== total) return;
      if (partial.parts[index] === undefined) partial.received += 1;
      partial.parts[index] = message.x;
      if (partial.received < total) return;
      this.#partial.delete(key);
      text = Buffer.from(partial.parts.join(''), 'base64').toString('utf8');
    }

    return text;
  }

  frameNotifications(
    replica: string,
    target: { readonly u: string; readonly d: string },
    text: string,
  ): Notification[] {
    const whole = this.direct(replica, { t: 'tx', r: this.replicaId, ...target, x: text });
    if (Buffer.byteLength(whole.payload) <= MAX_NOTIFY_BYTES) return [whole];
    const encoded = Buffer.from(text, 'utf8').toString('base64');
    const total = Math.ceil(encoded.length / CHUNK_CHARS);
    const c = (this.#chunkSeq += 1);
    const chunks: Notification[] = [];
    for (let i = 0; i < total; i += 1) {
      const x = encoded.slice(i * CHUNK_CHARS, (i + 1) * CHUNK_CHARS);
      chunks.push(
        this.direct(replica, { t: 'tx', r: this.replicaId, ...target, x, c, i, n: total }),
      );
    }
    return chunks;
  }

  channelOf(replica: string): string {
    return `${HUB_CHANNEL}_${replica}`;
  }

  broadcast(message: Message): Notification {
    return { channel: HUB_CHANNEL, payload: JSON.stringify(message) };
  }

  direct(replica: string, message: Message): Notification {
    return { channel: this.channelOf(replica), payload: JSON.stringify(message) };
  }
}
