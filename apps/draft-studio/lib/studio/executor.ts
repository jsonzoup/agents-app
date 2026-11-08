/** Application-side delivery scheduler. Persistent intents are the source of truth;
 * this class serializes session admission, never drives a model or a creation workflow. */
export class StudioExecutor {
  private inputs = new Map<string, Promise<void>>();
  private sessions = new Map<string, Promise<void>>();
  private closed = false;
  run(id: string, sessionId: string, dispatch: () => Promise<void>): Promise<void> {
    const existing = this.inputs.get(id); if (existing) return existing;
    if (this.closed) return Promise.resolve();
    const previous = this.sessions.get(sessionId) ?? Promise.resolve();
    const task = previous.catch(() => undefined).then(() => { if (!this.closed) return dispatch(); }).finally(() => {
      this.inputs.delete(id); if (this.sessions.get(sessionId) === task) this.sessions.delete(sessionId);
    });
    // Both reservations are synchronous, before restoring a session or sending input.
    this.inputs.set(id, task); this.sessions.set(sessionId, task); return task;
  }
  async close() { this.closed = true; await Promise.allSettled([...this.inputs.values()]); }
}
