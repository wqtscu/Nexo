'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {readDocument, writeDocument} = require('../workspace/atomic-state.cjs');

const retryable = new Set(['failed', 'waiting', 'pending']);
const saved = new Set(['indexed', 'partial', 'already_attached', 'needs_ocr']);
const activeIndex = new Set(['queued', 'running', 'cancelling']);
const resumableIndex = new Set(['interrupted', 'cancelled']);

function installOpenBatches({handlers, root, library, online, fetchMany, notify, now=Date.now}) {
    const folder = path.join(root, 'open-batches');
    const active = new Map();
    const cached = new Map();
    let closing = false;
    let chain = Promise.resolve();

    function serialized(action) {
        const task = chain.then(action);
        chain = task.catch(() => {});
        return task;
    }

    function file(id) {
        if (typeof id !== 'string' || !id || id.length > 150) throw Error('请选择文献集合');
        return path.join(folder, createHash('sha256').update(id).digest('hex')+'.json');
    }

    async function read(id) {
        if (cached.has(id)) return cached.get(id);
        try {
            const {value} = await readDocument(file(id));
            if (value.version !== 1 || value.projectId !== id || !Array.isArray(value.documentIds) ||
                !value.results || typeof value.results !== 'object' || Array.isArray(value.results)) {
                throw Error('开放全文进度记录格式无效');
            }
            if (value.status === 'running') value.status = 'paused';
            cached.set(id, value);
            return value;
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            return null;
        }
    }

    async function save(batch) {
        await fs.mkdir(folder, {recursive:true, mode:0o700});
        await writeDocument(file(batch.projectId), JSON.stringify(batch));
        cached.set(batch.projectId, batch);
        notify(batch.projectId);
    }

    function remaining(batch) {
        return batch.documentIds.filter(id=>!batch.results[id]||retryable.has(batch.results[id].status));
    }

    async function reconcile(batch) {
        if (!batch) return batch;
        const documentIds = batch.documentIds.filter(id=>!saved.has(batch.results[id]?.status));
        if (!documentIds.length) return batch;
        const jobIds = [...new Set(documentIds.map(id=>batch.results[id])
            .filter(item=>item?.status==='pending' && item.jobId).map(item=>item.jobId))];
        const snapshot = await (await library()).batchAttachments({projectId:batch.projectId,documentIds,jobIds});
        const documents = new Map(snapshot.documents.map(item=>[item.documentId,item]));
        const jobs = new Map(snapshot.jobs.map(item=>[item.id,item]));
        const results = {...batch.results};
        let changed = false;
        for (const documentId of documentIds) {
            const old = results[documentId];
            const document = documents.get(documentId);
            if (document) {
                results[documentId] = {...document,status:old?.status==='pending' ? document.status : 'already_attached',
                    indexStatus:document.status};
                changed = true;
                continue;
            }
            if (old?.status!=='pending' || !old.jobId) continue;
            const candidate = jobs.get(old.jobId);
            const job = candidate?.documentId===documentId ? candidate : undefined;
            if (job && (activeIndex.has(job.status) || resumableIndex.has(job.status))) {
                const indexing = activeIndex.has(job.status);
                if (indexing !== (old.indexing===true)) {
                    results[documentId] = {...old,indexing};
                    changed = true;
                }
            } else {
                const {jobId,indexing,...item} = old;
                results[documentId] = {...item,status:'failed',
                    reason:String(job?.error || '全文附件未完成索引，可重试或补挂本地 PDF').slice(0,500)};
                changed = true;
            }
        }
        if (!changed) return batch;
        if (batch.documentIds.every(id=>saved.has(results[id]?.status))) {
            return {...batch,results,status:'completed',issue:'',pauseReason:undefined};
        }
        const waiting = Object.values(results).some(item=>item.status==='waiting');
        return {...batch,results,status:batch.status==='waiting' && !waiting ? 'completed' : batch.status};
    }

    async function refresh(id) {
        const batch = await read(id);
        if (closing || active.has(id)) return batch;
        const updated = await reconcile(batch);
        if (updated!==batch) await save(updated);
        return updated;
    }

    function view(batch) {
        if (!batch || batch.status==='idle') return {};
        const items = batch.documentIds.map(id=>batch.results[id]).filter(Boolean);
        const awaiting = remaining(batch);
        const indexing = items.filter(item=>item.status==='pending' && item.indexing===true).length;
        const waiting = items.filter(item=>item.status==='waiting' && item.retryAt>now());
        const run = active.get(batch.projectId);
        return {
            projectId:batch.projectId, status:batch.status, folder:batch.folder, issue:batch.issue, pauseReason:batch.pauseReason,
            automatic:batch.automatic===true, queuedImports:batch.imports?.length||0,
            items, total:batch.documentIds.length, completed:items.filter(item=>item.status!=='pending').length,
            saved:items.filter(item=>saved.has(item.status)).length,
            remaining:awaiting.length, canResume:batch.status!=='running'&&awaiting.length>indexing,
            ...(batch.status==='running' && run ? {attemptCompleted:run.completed,attemptTotal:run.total} : {}),
            ready:awaiting.length-waiting.length-indexing,
            indexingCount:indexing,
            nextRetryAt:waiting.length?Math.min(...waiting.map(item=>item.retryAt)):0,
            waitingCount:waiting.length,
        };
    }

    // Settings and the small list of imports waiting for a busy collection
    // share its atomic checkpoint. A preference alone is not a visible batch.
    const empty = projectId => ({version:1,projectId,status:'idle',folder:'',documentIds:[],results:{}});
    async function modify(batch, patch) {
        const next = {...batch,...patch};
        await save(next);
        active.get(batch.projectId)?.replace(next);
        return next;
    }

    async function drainImports(batch) {
        if (!batch?.autoEnabled || !batch.imports?.length || active.has(batch.projectId) || closing) return batch;
        // Do not broaden a pending manual folder operation or retry its failures.
        const unfinished = remaining(batch).length>0;
        if (unfinished && batch.folder) return batch;
        const selected = new Set(batch.imports);
        const next = {...(unfinished ? batch : empty(batch.projectId)), autoEnabled:true, automatic:true, imports:[],
            documentIds:[...(unfinished ? batch.documentIds : []), ...selected]};
        if (!online() || (unfinished && batch.status==='paused')) {
            const paused = {...next,status:'paused',pauseReason:online() ? batch.pauseReason : 'offline'};
            await save(paused);
            return paused;
        }
        await start(next, selected);
        return read(batch.projectId);
    }

    function imported(job) {
        if (!['completed','completed_with_errors'].includes(job.status)) return Promise.resolve();
        const candidates = new Set(job.items.filter(item=>item.documentId && !item.attachmentStatus &&
            ['metadata_only','missing'].includes(item.status)).map(item=>item.documentId));
        if (!candidates.size) return Promise.resolve();
        return serialized(async()=>{
            const batch=await read(job.projectId);
            if (!batch?.autoEnabled || closing) return;
            // Use the same local DOI grouping as manual batches. Never forward
            // records from another import, or one already represented by a PDF.
            const current=await (await library()).missingFullText({projectId:job.projectId});
            const known = new Set([...batch.documentIds,...(batch.imports||[])]);
            const additions = current.documentIds.filter(id=>candidates.has(id)&&!known.has(id));
            if (!additions.length || closing) return;
            await drainImports(await modify(batch,{imports:[...(batch.imports||[]),...additions]}));
        });
    }

    handlers.literatureAutoFullText = async ({projectId,enabled}={})=>{
        const {state,settled}=await serialized(async()=>{
            if (enabled!==undefined && typeof enabled!=='boolean') throw Error('全文获取选项无效');
            const batch=await read(projectId) || empty(projectId);
            const state={projectId,enabled:batch.autoEnabled===true,online:!!online()};
            if (enabled===undefined || enabled===state.enabled) return {state};
            const {projects}=await (await library()).projects({});
            if (closing || !projects.some(project=>project.id===projectId)) throw Error('文献项目不存在或已归档');
            await modify(batch,{autoEnabled:enabled,imports:[]});
            const run=!enabled && batch.automatic && active.get(projectId);
            if (run) run.controller.abort();
            return {state:{...state,enabled},settled:run?.promise};
        });
        // The completion callback itself uses the serial queue.
        await settled;
        return state;
    };

    async function start(batch, selected) {
        if (closing || !online()) throw Error('当前为离线模式');
        const ids = remaining(batch).filter(id=>(!selected || selected.has(id)) && !batch.results[id]?.indexing && !(batch.results[id]?.retryAt>now()));
        if (!ids.length && batch.documentIds.length) return view(batch);
        const run = {controller:new AbortController(), completed:0, total:ids.length, replace:next=>{batch=next;}};
        batch = {...batch, automatic:!!selected, status:'running', issue:'', pauseReason:undefined};
        active.set(batch.projectId, run);
        try { await save(batch); }
        catch (error) { active.delete(batch.projectId); throw error; }
        const signal = run.controller.signal;
        const update = (item, finished=false) => serialized(async () => {
            const next = {...batch, results:{...batch.results, [item.documentId]:item}};
            await save(next);
            batch = next;
            if (finished) run.completed++;
        });
        run.promise = Promise.resolve().then(()=>{
            signal.throwIfAborted();
            return fetchMany({projectId:batch.projectId,documentIds:ids}, signal,
                (_step, item)=>update(item,true), {resume:id=>batch.results[id], indexStarted:update});
        })
            .then(()=>{
                if (signal.aborted || !online()) return 'paused';
                if (Object.values(batch.results).some(item=>item.status==='waiting')) return 'waiting';
                return 'completed';
            })
            .catch(error=>{
                if (signal.aborted || !online()) return 'paused';
                batch = {...batch, issue:String(error.message||error).slice(0,500)};
                return 'failed';
            })
            .then(status=>serialized(async ()=>{
                const pauseReason = status==='paused' ? run.pauseReason : undefined;
                const finished = {...batch,status,pauseReason};
                try { await save(closing ? finished : await reconcile(finished).catch(()=>finished)); }
                finally { active.delete(batch.projectId); }
                await drainImports(await read(batch.projectId));
            }));
        // The persisted running state can still be recovered if the final write fails.
        run.promise.catch(error=>{
            cached.set(batch.projectId, {...batch,status:'paused',issue:String(error.message||error).slice(0,500)});
            notify(batch.projectId);
        });
        return view(batch);
    }

    handlers.literatureBatchStart = ({projectId, folder:scope=''}={}) => serialized(async ()=>{
        if (closing || !online()) throw Error('当前为离线模式');
        const previous = await refresh(projectId);
        if (active.has(projectId)) return view(previous);
        if (previous && remaining(previous).length) return previous.folder===scope ? start(previous) : view(previous);
        const {documentIds} = await (await library()).missingFullText({projectId,folder:scope});
        return start({...empty(projectId),folder:scope,documentIds,autoEnabled:previous?.autoEnabled===true});
    });
    handlers.literatureBatchStatus = ({projectId}={})=>serialized(async ()=>view(await drainImports(await refresh(projectId))));
    handlers.literatureBatchResume = ({projectId}={})=>serialized(async ()=>{
        const batch = await refresh(projectId);
        return batch && !active.has(projectId) && remaining(batch).length ? start(batch) : view(batch);
    });
    handlers.literatureBatchCancel = async ({projectId}={})=>{
        const run = await serialized(()=>{
            const current=active.get(projectId);
            current?.controller.abort();
            return current;
        });
        if (run) await run.promise;
        return {cancelled:!!run};
    };

    async function pause(reason) {
        const runs = [...active.values()];
        for (const run of runs) {
            if (reason) run.pauseReason = reason;
            run.controller.abort();
        }
        // Wait for an overlapping start to publish its completion promise.
        await serialized(()=>{});
        await Promise.allSettled(runs.map(run=>run.promise));
    }

    return {pause,imported,refreshAttachments:projectId=>serialized(()=>refresh(projectId)),close(){ closing=true; return pause(); }};
}

module.exports = {installOpenBatches};
