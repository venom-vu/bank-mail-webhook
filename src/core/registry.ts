export class Registry<T extends { readonly name: string }> {
  private readonly items = new Map<string, T>();

  constructor(private readonly kind: string) {}

  register(item: T): void {
    if (this.items.has(item.name)) {
      throw new Error(`${this.kind} "${item.name}" is already registered`);
    }
    this.items.set(item.name, item);
  }

  get(name: string): T {
    const item = this.items.get(name);
    if (!item) throw new Error(`Unknown ${this.kind} "${name}"`);
    return item;
  }

  list(): T[] {
    return [...this.items.values()];
  }
}
