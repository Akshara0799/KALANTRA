/** A small typed event emitter: `on` returns the function that removes the listener. */
export class Emitter<Events extends Record<string, unknown>> {
  private readonly handlers: { [K in keyof Events]?: Array<(data: Events[K]) => void> } = {};

  on<K extends keyof Events>(event: K, handler: (data: Events[K]) => void): () => void {
    (this.handlers[event] ??= []).push(handler);
    return () => {
      this.handlers[event] = (this.handlers[event] ?? []).filter((h) => h !== handler);
    };
  }

  protected emit<K extends keyof Events>(event: K, data: Events[K]): void {
    for (const handler of [...(this.handlers[event] ?? [])]) handler(data);
  }
}
