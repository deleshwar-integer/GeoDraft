/** State outside React, so that a mouse move or a typed letter does not render the whole page. */
export class Store<T extends object> {
  private readonly listeners = new Set<() => void>();
  constructor(private value: T) {}

  get = () => this.value;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };

  set(changes: Partial<T>) {
    this.value = { ...this.value, ...changes };
    this.listeners.forEach(listener => listener());
  }
}
