import type { StudioRepository } from './repository';

type Row = { kind: string; key: string; payload: string; generation: number; sequence: number; attempts: number };
type Handler = { run: (payload: any, key: string) => Promise<void>; limit: number };

/** Durable, coalescing application notifications. Never use this queue to retry paid submissions.
 * Inspired by dsh-superagent's Effects; DSH remains the only agent loop. */
export class StudioEffects {
  private handlers = new Map<string, Handler>();
  private active = new Map<string, Promise<void>>();
  private scheduled = false;
  private closed = false;
  private timer: ReturnType<typeof setInterval>;
  constructor(readonly repo: StudioRepository, private now = () => Date.now()) {
    repo.db.exec(`CREATE TABLE IF NOT EXISTS studio_effects (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, key TEXT NOT NULL,
      payload TEXT NOT NULL CHECK(json_valid(payload)), generation INTEGER NOT NULL DEFAULT 1,
      attempts INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL, error TEXT NOT NULL DEFAULT '', UNIQUE(kind,key));
      CREATE INDEX IF NOT EXISTS studio_effects_due ON studio_effects(kind,due,sequence);`);
    this.timer = setInterval(() => this.kick(), 1000); this.timer.unref();
  }
  handle<T>(kind: string, run: (payload: T, key: string) => Promise<void>, limit = 1) {
    if (this.handlers.has(kind) || !Number.isInteger(limit) || limit < 1) throw new Error('Invalid effect handler');
    this.handlers.set(kind, { run, limit }); this.kick();
  }
  enqueue(kind: string, key: string, payload: unknown) {
    this.repo.db.prepare(`INSERT INTO studio_effects(kind,key,payload,due) VALUES(?,?,?,?)
      ON CONFLICT(kind,key) DO UPDATE SET payload=excluded.payload,generation=generation+1,attempts=0,due=excluded.due,error=''`)
      .run(kind, key, JSON.stringify(payload), this.now());
    this.repo.afterCommit(() => this.kick());
  }
  kick() {
    if (!this.repo.db.isOpen) { this.closed = true; clearInterval(this.timer); return; }
    if (this.closed || this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => { this.scheduled = false; if (!this.closed) this.dispatch(); });
  }
  private dispatch() {
    if (this.closed || !this.repo.db.isOpen) return;
    for (const [kind, handler] of this.handlers) {
      const keys = new Set([...this.active.keys()].filter(id => id.startsWith(`${kind}\0`)));
      let room = handler.limit - keys.size;
      if (room <= 0) continue;
      const rows = this.repo.db.prepare('SELECT * FROM studio_effects WHERE kind=? AND due<=? ORDER BY sequence LIMIT ?')
        .all(kind, this.now(), room + keys.size) as unknown as Row[];
      for (const row of rows) {
        const id = `${kind}\0${row.key}`; if (this.active.has(id)) continue;
        if (room-- <= 0) break;
        // Reserve synchronously before a handler can await or enqueue its successor.
        const task = Promise.resolve().then(() => handler.run(JSON.parse(row.payload), row.key))
          .then(() => { if (this.repo.db.isOpen) this.repo.db.prepare('DELETE FROM studio_effects WHERE sequence=? AND generation=?').run(row.sequence, row.generation); })
          .catch(() => {
            if (!this.closed && this.repo.db.isOpen) this.repo.db.prepare('UPDATE studio_effects SET attempts=attempts+1,due=?,error=? WHERE sequence=? AND generation=?')
              .run(this.now() + Math.min(60_000, 2000 * 2 ** Math.min(row.attempts, 5)), '通知暂未确认送达，将核对原消息后重试。', row.sequence, row.generation);
          }).finally(() => { this.active.delete(id); this.kick(); });
        this.active.set(id, task);
      }
    }
  }
  async idle() {
    do { if (!this.closed) this.dispatch(); await Promise.allSettled([...this.active.values()]); } while (this.active.size);
  }
  async close() {
    this.closed = true; clearInterval(this.timer); await Promise.allSettled([...this.active.values()]);
  }
}
