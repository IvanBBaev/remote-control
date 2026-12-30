/** What the recognizer reports: the words heard so far, and whether an utterance ended. */
export interface Heard {
  text: string;
  closed: boolean;
}

const normalize = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

function join(before: string, after: string): string {
  if (!before || !after || /\s$/.test(before)) return before + after;
  return `${before} ${after}`;
}

/**
 * Builds the composer text from what was typed before and what is being dictated.
 * After a pause the on-device recognizer may start again from an empty transcript, so an
 * ended utterance is kept unless the next report still begins with it.
 */
export function dictatedText(typed: string): (heard: Heard) => string {
  let kept = typed;
  let utterance = '';
  let closed = false;
  return (heard) => {
    if (closed && heard.text && !normalize(heard.text).startsWith(normalize(utterance))) {
      kept = join(kept, utterance);
      utterance = '';
    }
    // An empty report carries no words, so it must not erase the ones already shown.
    if (heard.text) {
      utterance = heard.text;
      closed = false;
    }
    closed ||= heard.closed;
    return join(kept, utterance);
  };
}
