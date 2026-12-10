export class HistoryStore<T> {
  private stack: T[] = [];
  private index = -1;
  private readonly clone: (value: T) => T;

  constructor(private readonly maxEntries = 80, cloneFn?: (value: T) => T) {
    this.clone = cloneFn ?? ((v) => JSON.parse(JSON.stringify(v)) as T);
  }

  reset(initial: T): void {
    this.stack = [this.clone(initial)];
    this.index = 0;
  }

  push(snapshot: T): void {
    if (this.index < this.stack.length - 1) {
      this.stack = this.stack.slice(0, this.index + 1);
    }
    this.stack.push(this.clone(snapshot));
    if (this.stack.length > this.maxEntries) {
      const overflow = this.stack.length - this.maxEntries;
      this.stack.splice(0, overflow);
    }
    this.index = this.stack.length - 1;
  }

  canUndo(): boolean {
    return this.index > 0;
  }

  canRedo(): boolean {
    return this.index >= 0 && this.index < this.stack.length - 1;
  }

  undo(): T | null {
    if (!this.canUndo()) return null;
    this.index--;
    return this.clone(this.stack[this.index]!);
  }

  redo(): T | null {
    if (!this.canRedo()) return null;
    this.index++;
    return this.clone(this.stack[this.index]!);
  }

  current(): T | null {
    return this.index >= 0 && this.index < this.stack.length ? this.clone(this.stack[this.index]!) : null;
  }
}
