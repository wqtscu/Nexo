'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const LIMITS = Object.freeze({ tasks: 500, runs: 1000, inbox: 1000, audit: 2000, bytes: 8 * 1024 * 1024 });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const timestamp = n => Number.isSafeInteger(n) && n >= 0;
function assert(ok, message) { if (!ok) throw new Error(message); }
function plain(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function validateState(s) {
  assert(plain(s) && s.version === 1 && timestamp(s.revision), 'Invalid background state version');
  for (const key of ['tasks', 'runs', 'inbox', 'audit']) assert(Array.isArray(s[key]) && s[key].length <= LIMITS[key], `Invalid ${key} limit`);
  const ids = new Set();
  for (const t of s.tasks) {
    assert(plain(t) && UUID.test(t.id) && !ids.has(t.id), 'Invalid task ID'); ids.add(t.id);
    assert(typeof t.title === 'string' && t.title.length > 0 && t.title.length <= 200 && typeof t.kind === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(t.kind), 'Invalid task title/kind');
    assert(plain(t.payload) && Buffer.byteLength(JSON.stringify(t.payload)) <= 65536, 'Invalid task payload');
    assert(typeof t.enabled === 'boolean' && ['scheduled','paused','running','completed','failed','interrupted'].includes(t.status), 'Invalid task status');
    assert((t.nextRunAt === null || timestamp(t.nextRunAt)) && timestamp(t.createdAt) && timestamp(t.updatedAt), 'Invalid task time');
    assert(Number.isInteger(t.failureCount) && t.failureCount >= 0 && Number.isInteger(t.maxAttempts) && t.maxAttempts >= 1 && t.maxAttempts <= 5, 'Invalid attempts');
    assert(Number.isInteger(t.timeoutMs) && t.timeoutMs >= 100 && t.timeoutMs <= 3600000, 'Invalid timeout');
    assert(plain(t.schedule) && (t.schedule.type === 'once' ? timestamp(t.schedule.at) : t.schedule.type === 'interval' && Number.isSafeInteger(t.schedule.everyMs) && t.schedule.everyMs >= 1000 && t.schedule.everyMs <= 31536000000 && timestamp(t.schedule.startAt)), 'Invalid schedule');
  }
  for (const [key, statuses] of [['runs',['running','succeeded','failed','cancelled','interrupted','timed_out']], ['inbox',null], ['audit',null]]) {
    const seen = new Set();
    for (const item of s[key]) {
      assert(plain(item) && UUID.test(item.id) && !seen.has(item.id), `Invalid ${key} ID`); seen.add(item.id);
      if (key === 'runs') assert(ids.has(item.taskId) && statuses.includes(item.status) && timestamp(item.startedAt) && (item.finishedAt === null || timestamp(item.finishedAt)), 'Invalid run');
      if (key === 'inbox') assert(timestamp(item.createdAt) && typeof item.read === 'boolean' && typeof item.summary === 'string' && item.summary.length <= 4000, 'Invalid inbox item');
      if (key === 'audit') assert(timestamp(item.at) && typeof item.action === 'string' && item.action.length <= 100, 'Invalid audit item');
    }
  }
  assert(Buffer.byteLength(JSON.stringify(s)) <= LIMITS.bytes, 'Background state too large');
  return s;
}
function secureDirectory(directory) {
  const absolute = path.resolve(directory);
  let current = path.parse(absolute).root;
  for (const part of absolute.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try { fs.mkdirSync(current, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const st = fs.lstatSync(current);
    assert(st.isDirectory() && !st.isSymbolicLink(), 'Background path must not contain symlinks');
  }
  const st = fs.statSync(absolute);
  assert(typeof process.getuid !== 'function' || st.uid === process.getuid(), 'Background directory has another owner');
  assert((st.mode & 0o077) === 0, 'Background directory must be private (0700)');
  return absolute;
}
async function createBackgroundStore({ directory }) {
  assert(typeof directory === 'string' && directory.length > 0, 'Background directory required');
  const root = secureDirectory(directory);
  const target = path.join(root, 'state.json'), backup = path.join(root, 'state.backup.json'), lockPath = path.join(root, 'writer.lock');
  const nofollow = fs.constants.O_NOFOLLOW || 0;
  function readFile(file) {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | nofollow);
    try {
      const st = fs.fstatSync(fd);
      assert(st.isFile() && st.nlink === 1 && st.size <= LIMITS.bytes && (typeof process.getuid !== 'function' || st.uid === process.getuid()), 'Unsafe background file');
      assert((st.mode & 0o077) === 0, 'Background file is not private');
      return fs.readFileSync(fd, 'utf8');
    } finally { fs.closeSync(fd); }
  }
  const guard = path.join(root, 'writer.starting');
  fs.mkdirSync(guard, { mode: 0o700 }); // Ambiguous interrupted acquisition fails closed.
  const token = randomUUID(), guardOwner = path.join(guard, 'owner.json');
  const guardIdentity = fs.lstatSync(guard);
  const ownerTemp = path.join(guard, `.owner-${token}.tmp`);
  const ownerFd = fs.openSync(ownerTemp, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | nofollow, 0o600);
  try { fs.writeFileSync(ownerFd, JSON.stringify({ pid: process.pid, token, createdAt: Date.now() })); fs.fsyncSync(ownerFd); } finally { fs.closeSync(ownerFd); }
  fs.renameSync(ownerTemp, guardOwner);
  const guardFd = fs.openSync(guard, fs.constants.O_RDONLY | nofollow);
  try { fs.fsyncSync(guardFd); } finally { fs.closeSync(guardFd); }
  let lock;
  try {
  try { lock = fs.openSync(lockPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | nofollow, 0o600); }
  catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const previous = JSON.parse(readFile(lockPath));
    assert(Number.isInteger(previous.pid) && previous.pid > 0, 'Invalid writer lock');
    let dead = false;
    try { process.kill(previous.pid, 0); } catch (err) { if (err.code === 'ESRCH') dead = true; }
    assert(dead, 'Background store already has a writer');
    fs.unlinkSync(lockPath);
    lock = fs.openSync(lockPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | nofollow, 0o600);
  }
  try { fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, token })); fs.fsyncSync(lock); } finally { fs.closeSync(lock); }
  } finally {
    // Remove only our own guard and known metadata, never a replacement or
    // unexpected contents. An interrupted guard is left for explicit recovery.
    const current = fs.lstatSync(guard);
    assert(current.isDirectory() && !current.isSymbolicLink() && current.ino === guardIdentity.ino && current.dev === guardIdentity.dev, 'Writer startup guard changed');
    assert(JSON.parse(readFile(guardOwner)).token === token, 'Writer startup owner changed');
    fs.unlinkSync(guardOwner); fs.rmdirSync(guard);
  }
  function release() { if (JSON.parse(readFile(lockPath)).token === token) fs.unlinkSync(lockPath); }
  function atomic(file, data) {
    // Never follow a pre-existing target, including hard links.
    try { const st = fs.lstatSync(file); assert(st.isFile() && !st.isSymbolicLink() && st.nlink === 1, 'Unsafe state target'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const temp = path.join(root, `.state-${randomUUID()}.tmp`);
    const fd = fs.openSync(temp, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | nofollow, 0o600);
    try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temp, file);
    const dir = fs.openSync(root, fs.constants.O_RDONLY); try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
  }
  let state, recovered = false;
  try {
    try { state = validateState(JSON.parse(readFile(target))); }
    catch (e) {
      // Unsafe paths fail closed; corruption alone may recover the private backup.
      if (['ELOOP','EACCES','EPERM'].includes(e.code) || /Unsafe|not private/.test(e.message)) throw e;
      try { state = validateState(JSON.parse(readFile(backup))); recovered = true; }
      catch (b) {
        if (e.code === 'ENOENT' && b.code === 'ENOENT') state = { version: 1, revision: 0, tasks: [], runs: [], inbox: [], audit: [] };
        else throw new Error(`Background state recovery failed: ${b.message}`);
      }
    }
  } catch (e) { release(); throw e; }
  let queue = Promise.resolve(), closed = false, fatal = null;
  const store = {
    recovered,
    read: () => structuredClone(state),
    update(mutator) {
      if (closed || fatal) return Promise.reject(fatal || new Error('Background store closed'));
      const work = queue.then(() => {
        if (fatal) throw fatal;
        const draft = structuredClone(state), result = mutator(draft);
        assert(!result || typeof result.then !== 'function', 'Store mutators must be synchronous');
        draft.revision++;
        // Ring counts alone are not enough when summaries vary in size. Drop only
        // historical records to keep durable state below its byte budget.
        let bytes = Buffer.byteLength(JSON.stringify(draft));
        for (const key of ['audit', 'inbox', 'runs']) {
          while (bytes > LIMITS.bytes && draft[key].length) {
            const index = key === 'runs' ? draft.runs.findIndex(r => r.status !== 'running') : 0;
            if (index < 0) break;
            const [removed] = draft[key].splice(index, 1);
            bytes -= Buffer.byteLength(JSON.stringify(removed)) + 1;
          }
        }
        validateState(draft);
        const data = JSON.stringify(draft);
        try {
          // Backup is the previous committed revision; scheduler pauses on recovery.
          if (!recovered) atomic(backup, JSON.stringify(state));
          atomic(target, data); state = draft; recovered = false;
        } catch (e) { fatal = e; throw e; }
        return structuredClone(result);
      });
      queue = work.catch(() => {}); return work;
    },
    async close() { if (closed) return; closed = true; await queue; release(); }
  };
  return store;
}
module.exports = { createBackgroundStore, validateState, LIMITS, UUID };
