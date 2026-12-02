export class JobQueue {
  private readonly running = new Map<string, Promise<void>>();

  isRunning(id: string): boolean {
    return this.running.has(id);
  }

  /**
   * Start work in the background. Returns false if that id is already running.
   */
  enqueue(id: string, work: () => Promise<void>): boolean {
    if (this.running.has(id)) return false;
    const promise = Promise.resolve()
      .then(work)
      .catch(() => undefined)
      .finally(() => {
        this.running.delete(id);
      });
    this.running.set(id, promise);
    return true;
  }

  async wait(id: string): Promise<void> {
    await this.running.get(id);
  }

  async waitAll(): Promise<void> {
    await Promise.all([...this.running.values()]);
  }
}
