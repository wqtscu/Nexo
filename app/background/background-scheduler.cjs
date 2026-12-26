'use strict';
const { randomUUID } = require('node:crypto');
const { LIMITS, UUID } = require('./background-store.cjs');
const copy = value => structuredClone(value);
async function createScheduler({ store, executors, now = Date.now, timers = { setTimeout, clearTimeout }, minDelayMs = 1000 }) {
  const registry = executors instanceof Map ? new Map(executors) : new Map(Object.entries(executors || {}));
  const active = new Map();
  let stopped = false, started = false, timer = null, serial = Promise.resolve(), fatal = null;
  const enqueue = fn => { const p = serial.then(fn); serial = p.catch(() => {}); return p; };
  function audit(s, action, taskId = null) { s.audit.push({ id: randomUUID(), at: now(), action, taskId }); s.audit = s.audit.slice(-LIMITS.audit); }
  function inbox(s, taskId, summary, details) {
    const item = { id: randomUUID(), taskId, createdAt: now(), read: false, summary: String(summary || '').slice(0,4000) };
    if (details !== undefined) item.details = (typeof details === 'string' ? details : JSON.stringify(details)).slice(0,16000);
    s.inbox.push(item); s.inbox = s.inbox.slice(-LIMITS.inbox);
  }
  function find(s,id) { const task = s.tasks.find(t => t.id === id); if (!task) throw new Error('Unknown background task'); return task; }
  function available() { if (stopped || fatal) throw fatal || new Error('Scheduler stopped'); }
  function arm() {
    if (timer !== null) timers.clearTimeout(timer); timer = null;
    if (!started || stopped || fatal || active.size) return;
    const due = store.read().tasks.filter(t=>t.enabled && t.status === 'scheduled' && t.nextRunAt !== null).map(t=>t.nextRunAt);
    const delay = due.length ? Math.max(minDelayMs, Math.min(2147483647, Math.min(...due) - now())) : 60000;
    timer = timers.setTimeout(() => { timer = null; runDue().catch(e => { fatal = e; }); }, delay);
    timer?.unref?.();
  }
  function executorError(task) {
    const executor = registry.get(task.kind);
    if (!executor || typeof executor.execute !== 'function') return 'Unregistered background task kind';
    try { if (executor.validatePayload) { const result = executor.validatePayload(copy(task.payload)); if (result === false || result?.then) return 'Invalid task payload'; } } catch (e) { return e.message || 'Invalid task payload'; }
    return null;
  }
  await store.update(s => {
    for (const run of s.runs) if (run.status === 'running') { run.status = 'interrupted'; run.finishedAt = now(); run.summary = 'Previous process stopped before completion'; const t = find(s,run.taskId); t.enabled = false; t.status = 'interrupted'; t.nextRunAt = null; inbox(s,t.id,'Background task interrupted; review before resuming'); }
    if (store.recovered) { for (const t of s.tasks) { t.enabled = false; t.status = 'interrupted'; t.nextRunAt = null; } inbox(s,null,'Background state restored from backup; tasks paused for review'); }
    for (const t of s.tasks) { const error = executorError(t); if (error) { t.enabled = false; t.status = 'paused'; t.nextRunAt = null; inbox(s,t.id,`Task paused: ${t.title}`,error); } }
    audit(s,'scheduler_initialized');
  });
  function validateInput(input, previous) {
    if (!input || typeof input !== 'object') throw new Error('Task input required');
    const id = input.id || previous?.id || randomUUID();
    if (!UUID.test(id)) throw new Error('Invalid task ID');
    const kind = input.kind ?? previous?.kind;
    const executor = registry.get(kind);
    if (!executor || typeof executor.execute !== 'function') throw new Error('Unregistered background task kind');
    const payload = copy(input.payload ?? previous?.payload ?? {});
    if (executor.validatePayload) { const result = executor.validatePayload(payload); if (result === false || result?.then) throw new Error('Invalid task payload'); }
    const schedule = copy(input.schedule ?? previous?.schedule);
    if (!schedule) throw new Error('Task schedule required');
    if (schedule.type === 'interval' && schedule.startAt === undefined) schedule.startAt = now();
    const enabled = input.enabled ?? previous?.enabled ?? true;
    const preserveRunState = previous && previous.kind === kind && previous.enabled === enabled
      && JSON.stringify(previous.payload) === JSON.stringify(payload) && JSON.stringify(previous.schedule) === JSON.stringify(schedule);
    return { id, title: input.title ?? previous?.title, kind, payload, schedule, enabled,
      nextRunAt: preserveRunState ? previous.nextRunAt : enabled ? (schedule.type === 'once' ? schedule.at : schedule.startAt) : null,
      status: preserveRunState ? previous.status : enabled ? 'scheduled' : 'paused', failureCount: preserveRunState ? previous.failureCount : 0, maxAttempts: input.maxAttempts ?? previous?.maxAttempts ?? 1,
      timeoutMs: input.timeoutMs ?? previous?.timeoutMs ?? 60000, createdAt: previous?.createdAt ?? now(), updatedAt: now(),
      ...(previous?.checkpoint === undefined || previous.kind !== kind || JSON.stringify(previous.payload) !== JSON.stringify(payload) ? {} : { checkpoint: copy(previous.checkpoint) }) };
  }
  async function finish(record, outcome, value) {
    if (record.recorded) return;
    if (outcome === 'succeeded') {
      try {
        if (!value || typeof value !== 'object' || typeof value.summary !== 'string') throw new Error('Executor returned an invalid result');
        const serialized = JSON.stringify(value);
        if (Buffer.byteLength(serialized) > 100000) throw new Error('Executor result too large');
        if (value.checkpoint !== undefined && Buffer.byteLength(JSON.stringify(value.checkpoint)) > 65536) throw new Error('Checkpoint too large');
        value = JSON.parse(serialized);
      } catch (e) { outcome = 'failed'; value = e; record.invalidResult = true; }
    }
    await enqueue(async () => {
      if (record.recorded) return;
      try {
        await store.update(s => {
          const run = s.runs.find(r=>r.id === record.run.id), task = find(s,record.task.id);
          if (!run || run.status !== 'running') return;
          run.status = outcome; run.finishedAt = now();
          run.summary = String(outcome === 'succeeded' ? value?.summary || 'Completed' : value?.message || outcome).slice(0,4000);
          task.updatedAt = now();
          if (outcome === 'succeeded') {
            task.failureCount = 0;
            if (value?.checkpoint !== undefined) { if (Buffer.byteLength(JSON.stringify(value.checkpoint)) > 65536) throw new Error('Checkpoint too large'); task.checkpoint = copy(value.checkpoint); }
            if (value?.notify !== false) inbox(s,task.id,run.summary,value?.details);
          } else {
            task.failureCount++;
            inbox(s,task.id,`Task ${outcome}: ${task.title}`,run.summary);
          }
          if (record.cancelReason || stopped || outcome === 'cancelled' || outcome === 'interrupted' || outcome === 'timed_out') {
            task.enabled = false; task.nextRunAt = null; task.status = outcome === 'interrupted' ? 'interrupted' : 'paused';
          } else if (outcome === 'failed') {
            if (task.enabled && !record.invalidResult && record.executor.safeToRetry === true && task.failureCount < task.maxAttempts) {
              task.status = 'scheduled'; task.nextRunAt = now() + Math.min(3600000, 1000 * 2 ** (task.failureCount - 1));
            } else { task.status = 'failed'; task.enabled = false; task.nextRunAt = null; }
          } else if (!task.enabled) { task.status = 'paused'; task.nextRunAt = null; }
          else if (task.schedule.type === 'once') { task.status = 'completed'; task.enabled = false; task.nextRunAt = null; }
          else { task.status = 'scheduled'; const {startAt,everyMs} = task.schedule; task.nextRunAt = startAt + Math.max(0,Math.floor((now()-startAt)/everyMs)+1) * everyMs; }
          audit(s,`run_${outcome}`,task.id);
        });
      } catch (e) { fatal = e; throw e; }
      finally { record.recorded = true; if (record.settled) active.delete(record.run.id); arm(); }
    });
  }
  async function launch(taskId, manual = false) {
    available();
    if (active.size) { if (manual) throw Object.assign(new Error('Background executor is busy; task was not launched'), { code: 'BACKGROUND_BUSY' }); return null; }
    const snapshot = store.read(), task = find(snapshot,taskId), executor = registry.get(task.kind);
    const invalid = executorError(task);
    if (invalid) { await store.update(s => { const t = find(s,taskId); t.enabled = false; t.status = 'paused'; t.nextRunAt = null; inbox(s,taskId,`Task paused: ${t.title}`,invalid); audit(s,'task_invalid',taskId); }); return null; }
    if (!manual && (!task.enabled || task.status !== 'scheduled' || task.nextRunAt > now())) return null;
    const preservePausedInterval = manual && !task.enabled && task.schedule.type === 'interval';
    const run = { id: randomUUID(), taskId, status:'running', startedAt:now(), finishedAt:null, attempt:task.failureCount+1 };
    await store.update(s => { const t = find(s,taskId); t.status = 'running'; t.nextRunAt = null; if (manual) { t.enabled = !preservePausedInterval; t.failureCount = 0; } s.runs.push(run); s.runs = s.runs.slice(-LIMITS.runs); audit(s,'run_started',taskId); });
    if (stopped) {
      await store.update(s => { const t = find(s,taskId); t.status = 'interrupted'; t.enabled = false; t.nextRunAt = null; const r = s.runs.find(r => r.id === run.id); r.status = 'interrupted'; r.finishedAt = now(); audit(s,'run_interrupted',taskId); });
      return null;
    }
    const controller = new AbortController();
    const record = { task: copy(task), run, executor, controller, settled:false, recorded:false };
    active.set(run.id,record);
    record.timeout = timers.setTimeout(() => {
      record.cancelReason = 'timed_out'; controller.abort(new Error('Background task timed out'));
      finish(record,'timed_out',new Error('Execution timeout; task paused')).catch(e=>{fatal=e;});
    },task.timeoutMs);
    record.timeout?.unref?.();
    // Keep the global slot until the executor actually settles, even if it ignores abort.
    record.promise = Promise.resolve().then(() => { if (stopped || controller.signal.aborted) throw new Error('Execution stopped before launch'); return executor.execute({ task: copy(task), run: copy(run), signal:controller.signal }); }).then(
      result => finish(record,record.cancelReason || 'succeeded',result),
      error => finish(record,record.cancelReason || 'failed',error)
    ).catch(e=>{fatal=e;}).finally(() => { timers.clearTimeout(record.timeout); record.settled = true; if (record.recorded) active.delete(run.id); arm(); });
    return copy(run);
  }
  function runDue() { return enqueue(async () => { available(); const task = store.read().tasks.filter(t=>t.enabled && t.status === 'scheduled' && t.nextRunAt !== null && t.nextRunAt <= now()).sort((a,b)=>a.nextRunAt-b.nextRunAt)[0]; const result = task ? await launch(task.id) : null; arm(); return result; }); }
  function editTask(input, createOnly) { return enqueue(async () => { available(); const old = input?.id ? store.read().tasks.find(t=>t.id===input.id) : null; if (createOnly && old) throw new Error('Task already exists'); if ([...active.values()].some(r=>r.task.id === input?.id)) throw new Error('Cannot edit a running task'); const task = validateInput(input,old); await store.update(s=>{ const i = s.tasks.findIndex(t=>t.id===task.id); if(i<0)s.tasks.push(task);else s.tasks[i]=task; audit(s,old?'task_updated':'task_created',task.id); }); arm(); return copy(task); }); }
  async function cancelRecord(record, reason) { record.cancelReason = reason; timers.clearTimeout(record.timeout); record.controller.abort(new Error(reason)); }
  const api = {
    start() { available(); started = true; arm(); return api.status(); },
    runDue,
    createTask: input => editTask(input,true), upsertTask: input => editTask(input,false),
    pauseTask: id => enqueue(async()=>{ available(); await store.update(s=>{const t=find(s,id);t.enabled=false;t.status='paused';t.nextRunAt=null;t.updatedAt=now();audit(s,'task_paused',id);}); arm(); return find(store.read(),id); }),
    resumeTask: id => enqueue(async()=>{ available(); if([...active.values()].some(r=>r.task.id===id))throw new Error('Task still running'); await store.update(s=>{const t=find(s,id); if(!registry.has(t.kind))throw new Error('Unregistered background task kind');t.enabled=true;t.status='scheduled';t.failureCount=0;t.nextRunAt=Math.max(now(),t.schedule.type === 'once' ? t.schedule.at : t.schedule.startAt);t.updatedAt=now();audit(s,'task_resumed',id);});arm();return find(store.read(),id);}),
    runNow: id => enqueue(()=>launch(id,true)),
    async cancelRun(id) { const record = active.get(id); if (!record) return false; await cancelRecord(record,'cancelled'); await finish(record,'cancelled',new Error('Cancelled by user')); return true; },
    markInboxRead: id => enqueue(async()=>{available();return store.update(s=>{const item=s.inbox.find(i=>i.id===id);if(!item)throw new Error('Unknown inbox item');item.read=true;return item;});}),
    state: () => store.read(),
    status: () => ({ started, stopped, running:active.size, error:fatal?.message || null }),
    async close() { if(stopped)return;stopped=true;started=false;if(timer!==null)timers.clearTimeout(timer);timer=null;await serial;for(const record of active.values()){await cancelRecord(record,'interrupted');await finish(record,'interrupted',new Error('Scheduler stopped'));}await serial;await store.close(); }
  };
  return api;
}
module.exports = { createScheduler };
