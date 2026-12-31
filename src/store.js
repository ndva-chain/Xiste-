import { DatabaseSync } from "node:sqlite";

/** SQLite storage: ciphertext, signatures and public settings. Nothing here can be read or forged by the relay. */
export class Store {
  constructor(path = ":memory:") {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA secure_delete = ON;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS spaces (
        id TEXT PRIMARY KEY, space TEXT NOT NULL, ttl INTEGER NOT NULL, amount TEXT, pay_to TEXT,
        sequence INTEGER NOT NULL DEFAULT 0, state_root TEXT NOT NULL, transition_id TEXT NOT NULL, expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS entries (
        space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE, sequence INTEGER NOT NULL,
        delta TEXT NOT NULL, signature TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY (space_id, sequence)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS payments (
        hash TEXT PRIMARY KEY, space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE, receipt TEXT NOT NULL, created INTEGER NOT NULL
      );`);
    const q = (sql) => this.db.prepare(sql);
    this.q = {
      create: q(
        "INSERT OR IGNORE INTO spaces (id, space, ttl, amount, pay_to, state_root, transition_id, expires) VALUES (?,?,?,?,?,?,?,?)",
      ),
      get: q("SELECT * FROM spaces WHERE id = ? AND expires > ?"),
      move: q(
        "UPDATE spaces SET sequence = ?, state_root = ?, transition_id = ?, expires = ? WHERE id = ? AND sequence = ? AND state_root = ?",
      ),
      add: q("INSERT INTO entries VALUES (?,?,?,?,?)"),
      list: q("SELECT * FROM entries WHERE space_id = ? AND sequence > ? ORDER BY sequence LIMIT ?"),
      remove: q("DELETE FROM spaces WHERE id = ?"),
      sweep: q("DELETE FROM spaces WHERE expires <= ?"),
      bytes: q("SELECT page_count * page_size AS n FROM pragma_page_count(), pragma_page_size()"),
      paid: q("SELECT * FROM payments WHERE hash = ? AND space_id = ? AND created > ?"),
      pay: q("INSERT OR IGNORE INTO payments VALUES (?,?,?,?)"),
    };
  }
  create({ space, ttl, amount, payTo, head, now = Date.now() }) {
    const r = this.q.create.run(
      space.id,
      JSON.stringify(space),
      ttl,
      amount,
      payTo,
      head.stateRoot,
      head.transitionId,
      now + ttl * 1000,
    );
    return r.changes === 1;
  }
  get(id, now = Date.now()) {
    const r = this.q.get.get(id, now);
    return (
      r && {
        ...r,
        space: JSON.parse(r.space),
        head: { sequence: r.sequence, stateRoot: r.state_root, transitionId: r.transition_id },
      }
    );
  }
  /** Appends only if the head has not moved since it was read. */
  append(row, head, { delta, signature, payload }, now = Date.now()) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const { changes } = this.q.move.run(
        head.sequence,
        head.stateRoot,
        head.transitionId,
        now + row.ttl * 1000,
        row.id,
        row.sequence,
        row.state_root,
      );
      if (changes) this.q.add.run(row.id, head.sequence, JSON.stringify(delta), signature, payload);
      this.db.exec("COMMIT");
      return changes === 1;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  entries(id, after, limit) {
    return this.q.list.all(id, after, limit).map((e) => ({
      delta: JSON.parse(e.delta),
      signature: e.signature,
      data: Buffer.from(e.data).toString("base64url"),
    }));
  }
  remove(id) {
    this.q.remove.run(id);
  }
  sweep(now = Date.now()) {
    this.q.sweep.run(now);
  }
  bytes() {
    return this.q.bytes.get().n;
  }
  paid(hash, id, since) {
    return this.q.paid.get(hash, id, since)?.receipt;
  }
  pay(hash, id, receipt) {
    this.q.pay.run(hash, id, receipt, Date.now());
  }
  close() {
    this.db.close();
  }
}
