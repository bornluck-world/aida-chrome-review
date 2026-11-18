/**
 * The canvas's undo (D439, D440): with no limit, for this visit only, never
 * saved. Each step is `{ label, undo(), redo() }`; a pixel step keeps only
 * the rectangle it changed, before and after, so a long visit stays light.
 * Nothing outside the canvas is a step: not a message, a section or the Tray.
 */
export class History {
  constructor({ onChange = () => {} } = {}) {
    this.done = [];
    this.undone = [];
    this.onChange = onChange;
  }

  /** A step already done, to be undoable. A new step ends what could be redone. */
  push(step) {
    this.done.push(step);
    this.undone = [];
    this.onChange();
  }

  undo() {
    const step = this.done.pop();
    if (!step) return null;
    step.undo();
    this.undone.push(step);
    this.onChange();
    return step;
  }

  redo() {
    const step = this.undone.pop();
    if (!step) return null;
    step.redo();
    this.done.push(step);
    this.onChange();
    return step;
  }

  get canUndo() { return this.done.length > 0; }

  get canRedo() { return this.undone.length > 0; }

  /** Another board opened: its steps are not this one's. */
  clear() {
    this.done = [];
    this.undone = [];
    this.onChange();
  }
}
