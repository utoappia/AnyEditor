/**
 * Linear undo/redo stack with command pattern.
 * Each command knows how to apply and unapply itself.
 */

export interface Command {
  label: string;
  do(): void;
  undo(): void;
}

export class History {
  private stack: Command[] = [];
  private index = -1; // points at the last applied command
  private listeners = new Set<() => void>();

  push(cmd: Command, applyNow = true): void {
    // Truncate redo stack
    this.stack.length = this.index + 1;
    this.stack.push(cmd);
    this.index = this.stack.length - 1;
    if (applyNow) cmd.do();
    this.notify();
  }

  canUndo(): boolean { return this.index >= 0; }
  canRedo(): boolean { return this.index < this.stack.length - 1; }

  undo(): boolean {
    if (!this.canUndo()) return false;
    this.stack[this.index].undo();
    this.index--;
    this.notify();
    return true;
  }

  redo(): boolean {
    if (!this.canRedo()) return false;
    this.index++;
    this.stack[this.index].do();
    this.notify();
    return true;
  }

  clear(): void {
    this.stack = [];
    this.index = -1;
    this.notify();
  }

  describe(): { undo: string | null; redo: string | null } {
    return {
      undo: this.canUndo() ? this.stack[this.index].label : null,
      redo: this.canRedo() ? this.stack[this.index + 1].label : null,
    };
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify(): void {
    this.listeners.forEach((fn) => fn());
  }
}
