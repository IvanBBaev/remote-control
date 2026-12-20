interface Registration extends EventTarget {
  readonly waiting: Pick<ServiceWorker, 'postMessage'> | null;
  readonly installing: EventTarget | null;
}

/** Observe existing and future updates. Only the tab that requested activation reloads. */
export function watchUpdates(
  source: EventTarget & { readonly ready: Promise<Registration> },
  offer: (apply: () => void) => void,
  reload: () => void,
): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  void source.ready.then((registration) => {
    if (signal.aborted) return;
    let requested = false;
    const apply = () => {
      if (requested) return;
      requested = true;
      // Another tab may already have activated this update.
      if (!registration.waiting) return reload();
      source.addEventListener('controllerchange', reload, { once: true });
      registration.waiting.postMessage({ type: 'SKIP_WAITING' });
    };
    const check = () => {
      if (registration.waiting) offer(apply);
    };
    const observe = () => {
      registration.installing?.addEventListener('statechange', check, { signal });
      check();
    };
    registration.addEventListener('updatefound', observe, { signal });
    observe();
  });
  return () => controller.abort();
}
