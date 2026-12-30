import { requireOptionalNativeModule } from 'expo';

import { dictatedText, type Heard } from '../core/dictation';

/** The `Dictation` Expo module in `modules/dictation` (Swift, on-device recognition only). */
interface DictationModule {
  start(locale: string): Promise<'started' | 'denied' | 'unavailable' | 'cancelled'>;
  stop(): Promise<void>;
  cancel(): Promise<void>;
  addListener(event: 'onText', listener: (heard: Heard) => void): { remove(): void };
  addListener(event: 'onEnd', listener: () => void): { remove(): void };
}

const native = requireOptionalNativeModule<DictationModule>('Dictation');

/** False in a build without the module; the composer then shows no microphone. */
export const canDictate = native !== null;

export interface Dictation {
  /** Stop listening; the last words still arrive before `onEnd`. */
  stop(): void;
  /** Stop listening and ignore anything not delivered yet; `onEnd` is not called. */
  cancel(): void;
}

/**
 * Dictates into a field that already holds `typed`. `onText` gets the whole new field
 * text; `onEnd` runs once, with a message for the user when dictation could not start.
 */
export function dictate(
  typed: string,
  onText: (text: string) => void,
  onEnd: (problem?: string) => void,
): Dictation {
  const compose = dictatedText(typed);
  let live = true;
  const subscriptions = [
    native?.addListener('onText', (heard) => onText(compose(heard))),
    native?.addListener('onEnd', () => end()),
  ];
  const release = () => {
    live = false;
    for (const subscription of subscriptions) subscription?.remove();
  };
  const end = (problem?: string) => {
    if (!live) return;
    release();
    onEnd(problem);
  };
  const start = async () => {
    // English first; the phone needs the on-device model for the language.
    const outcome = await native?.start('en-US');
    if (outcome === 'started') return;
    if (outcome === 'denied') {
      end('Allow the microphone and speech recognition for this app in Settings.');
    } else if (outcome === 'cancelled') {
      end();
    } else {
      end('On-device dictation for English is not available on this phone.');
    }
  };
  start().catch(() => end('Dictation could not start.'));
  return {
    stop: () => void native?.stop().catch(() => end()),
    cancel: () => {
      if (!live) return;
      release();
      native?.cancel().catch(() => undefined);
    },
  };
}
