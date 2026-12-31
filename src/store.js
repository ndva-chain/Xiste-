import { DatabaseSync } from "node:sqlite";

/** SQLite storage. Holds ciphertext and public settings only. */
export class Store {
  constructor(path = ":memory:") {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS letters (
        id TEXT PRIMARY KEY, data BLOB NOT NULL, owner TEXT NOT NULL,
        created INTEGER NOT NULL, updated INTEGER NOT NULL, expires INTEGER NOT NULL,
        reads_left INTEGER, amount TEXT, pay_to TEXT
      );
      CREATE INDEX IF NOT EXISTS xistes_expires ON letters (expires);
      CREATE TABLE IF NOT EXISTS payments (
        hash TEXT PRIMARY KEY, id TEXT NOT NULL, receipt TEXT NOT NULL, created INTEGER NOT NULL
      );`);
    const q = (sql) => this.db.prepare(sql);
    this.q = {
      insert: q("INSERT OR IGNORE INTO letters VALUES (?,?,?,?,?,?,?,?,?)"),
      get: q("SELECT * FROM letters WHERE id = ? AND expires > ?"),
      use: q("UPDATE letters SET reads_left = reads_left - 1 WHERE id = ? AND reads_left > 0"),
      update: q("UPDATE letters SET data = ?, updated = ? WHERE id = ?"),
      remove: q("DELETE FROM letters WHERE id = ?"),
      sweep: q("DELETE FROM letters WHERE expires <= ?"),
      sweepPay: q("DELETE FROM payments WHERE id NOT IN (SELECT id FROM letters)"),
      stats: q("SELECT COUNT(*) AS count, COALESCE(SUM(LENGTH(data)), 0) AS bytes FROM letters"),
      paid: q("SELECT receipt FROM payments WHERE hash = ? AND id = ?"),
      pay: q("INSERT OR IGNORE INTO payments VALUES (?,?,?,?)"),
    };
  }
  insert(p) {
    const r = this.q.insert.run(
      p.id,
      p.data,
      p.owner,
      p.now,
      p.now,
      p.expires,
      p.readsLeft ?? null,
      p.amount ?? null,
      p.payTo ?? null,
    );
    return r.changes === 1;
  }
  get(id, now = Date.now()) {
    return this.q.get.get(id, now);
  }
  /** Counts one read. The letter is deleted when the last read is used. */
  use(row) {
    if (row.reads_left === null) return null;
    this.q.use.run(row.id);
    const left = row.reads_left - 1;
    if (left <= 0) this.q.remove.run(row.id);
    return left;
  }
  update(id, data, now = Date.now()) {
    this.q.update.run(data, now, id);
  }
  remove(id) {
    this.q.remove.run(id);
  }
  sweep(now = Date.now()) {
    this.q.sweep.run(now);
    this.q.sweepPay.run();
  }
  stats() {
    return this.q.stats.get();
  }
  paid(hash, id) {
    return this.q.paid.get(hash, id)?.receipt;
  }
  pay(hash, id, receipt) {
    this.q.pay.run(hash, id, receipt, Date.now());
  }
  close() {
    this.db.close();
  }
}
