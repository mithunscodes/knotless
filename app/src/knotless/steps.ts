// Progress of a multi-step flow, for the UI to show as it happens.

export type StepStatus = "active" | "done" | "failed" | "refused";

export interface StepLink {
  kind: "tx" | "contract" | "account";
  id: string;
}

export interface Step {
  label: string;
  status: StepStatus;
  link?: StepLink;
  /** A short result, e.g. why something was refused. */
  note?: string;
}

export interface StepHandle {
  done(link?: StepLink, note?: string): void;
  fail(note: string): void;
  refuse(note: string): void;
}

export class Steps {
  private list: Step[] = [];

  constructor(private readonly publish: (steps: Step[]) => void) {}

  private update(index: number, patch: Partial<Step>) {
    this.list = this.list.map((s, i) => (i === index ? { ...s, ...patch } : s));
    this.publish(this.list);
  }

  /** Starts a step and returns a handle to finish it. */
  begin(label: string): StepHandle {
    this.list = [...this.list, { label, status: "active" }];
    this.publish(this.list);
    const index = this.list.length - 1;
    return {
      done: (link, note) => this.update(index, { status: "done", link, note }),
      fail: (note) => this.update(index, { status: "failed", note }),
      refuse: (note) => this.update(index, { status: "refused", note }),
    };
  }

  /** Runs one step. A thrown error marks it failed and is rethrown. */
  async run<T>(label: string, work: () => Promise<T>, linkOf?: (result: T) => StepLink | undefined): Promise<T> {
    const step = this.begin(label);
    try {
      const result = await work();
      step.done(linkOf?.(result));
      return result;
    } catch (e) {
      step.fail(e instanceof Error ? e.message : String(e));
      throw e;
    }
  }

  /** Adds a step that is already done. */
  note(label: string, note?: string) {
    this.begin(label).done(undefined, note);
  }
}
