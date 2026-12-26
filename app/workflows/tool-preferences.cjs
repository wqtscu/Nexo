'use strict';

const c = require('./contract.cjs');

const scalar = spec => spec && ['number', 'integer', 'boolean', 'string'].includes(spec.type);
// Repeated scientific measurements cannot establish a default for a later experiment.
const repeatable = (key, spec) => scalar(spec) && !spec.unit &&
    (/^(?:digits|precision|decimal_places|output_format|export_format|colormap|palette|legend_position|show_legend)$/u.test(key) ||
        spec.semantic === 'model/choice');

function preferenceStore(database, atomic, resolveAgent, resolve) {
    const get = database.prepare('SELECT value FROM settings WHERE key = ?');
    const put = database.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
    const remove = database.prepare('DELETE FROM settings WHERE key=?');
    function storageKey(ref,projectId) {
        const key=ref ? 'tool-preferences:' + ref.digest : 'conversation-preferences';
        return projectId ? 'project-preferences:'+JSON.stringify([projectId,key]) : key;
    }
    function state(ref,projectId) {
        return JSON.parse(get.get(storageKey(ref,projectId))?.value || '{"entries":{},"observed":{}}');
    }
    function describe(entries) {
        const parameters = Object.fromEntries(entries.filter(item => item.port).map(item => [item.port, item.value]));
        return {entries, parameters, notes:entries.filter(item => !item.port).map(item => item.text)};
    }
    function read(ref,projectId) {return describe(Object.values(state(ref,projectId).entries));}
    function effective(ref,projectId) {
        const entries=state(ref).entries;
        if(projectId)for(const [key,item] of Object.entries(state(ref,projectId).entries)){
            if(item.origin==='explicit'||entries[key]?.origin!=='explicit')entries[key]=item;
        }
        return describe(Object.values(entries));
    }
    function update(ref, projectId, change) {
        const ports = ref ? resolve(resolveAgent(ref).workflow).inputs : {};
        atomic(() => {
            const data = state(ref,projectId);
            change(data, ports);
            c.requireThat(Object.keys(data.entries).length <= (ref ? 32 : 12), ref ? '每个工具最多保存 32 条偏好' : '最多保存 12 条通用对话偏好');
            if (Object.keys(data.entries).length || Object.keys(data.observed).length) put.run(storageKey(ref,projectId), JSON.stringify(data));
            else remove.run(storageKey(ref,projectId));
        });
        return read(ref,projectId);
    }
    function remember(ref, {parameters = {}, note, topic = 'general', replaceKey},projectId) {
        c.requireThat(c.object(parameters) && Object.keys(parameters).length <= 16, '请指定工具参数');
        c.requireThat(note === undefined || typeof note === 'string' && note.trim() && note.length <= 650, '偏好说明需要 1–650 字');
        c.requireThat(Object.keys(parameters).length || note, '缺少要记住的设置');
        return update(ref, projectId,(data, ports) => {
            if (replaceKey) {
                c.requireThat(Object.hasOwn(data.entries,replaceKey), '偏好已更新，请重新打开');
                delete data.entries[replaceKey]; delete data.observed[replaceKey];
            }
            for (const [port, value] of Object.entries(parameters)) {
                c.requireThat(Object.hasOwn(ports, port) && scalar(ports[port]), '只能固定已声明的单值参数');
                c.assertValue(value, ports[port], port);
                c.requireThat(typeof value !== 'string' || value.length <= 200, '参数值过长');
                const key='port:'+port;
                data.entries[key] = {key, port, value, text:port+' = '+JSON.stringify(value), origin:'explicit', updatedAt:Date.now()};
                delete data.observed[key];
            }
            if (note) {
                c.requireThat(typeof topic === 'string' && topic.trim() && topic.length <= 60, '偏好主题无效');
                const key='note:'+topic.trim();
                data.entries[key]={key, text:note.trim(), origin:'explicit', updatedAt:Date.now()};
            }
        });
    }
    function observe(ref, parameters,projectId) {
        return update(ref,projectId,(data, ports) => {
            for (const [port, value] of Object.entries(parameters)) {
                const key='port:'+port;
                if (!Object.hasOwn(ports,port) || !repeatable(port,ports[port]) || data.entries[key]?.origin === 'explicit') continue;
                c.assertValue(value,ports[port],port);
                const old=data.observed[key], count=old && old.value === value ? Math.min(3,old.count+1) : 1;
                data.observed[key]={value,count};
                if (count===3 && (data.entries[key] || Object.keys(data.entries).length < 32)) data.entries[key]={key,port,value,text:port+' = '+JSON.stringify(value),
                    origin:'repeated',updatedAt:Date.now()};
            }
        });
    }
    function learn(items,projectId) {
        if(!items.length)return;
        update(null,projectId,data=>{
            for(const {topic,note:text,origin,sourceId} of items) {
                const key='note:'+topic;
                const prior=data.entries[key];
                if(prior?.origin==='explicit' && origin!=='correction')continue;
                const last=data.observed[key], count=last?.text===text ? Math.min(3,last.count+1) : 1;
                data.observed[key]={text,count};
                if(origin==='repeated' && count<3)continue;
                if(origin==='repeated' && prior && prior.origin!=='repeated')continue;
                if(!prior && Object.keys(data.entries).length>=12)continue;
                data.entries[key]={key,text,origin,updatedAt:Date.now(),...(sourceId?{sourceId}:{})};
            }
        });
    }
    function forget(ref,key,expectedUpdate,projectId) {
        return update(ref,projectId,data => {
            if (key === undefined) { data.entries={}; data.observed={}; return; }
            c.requireThat(typeof key === 'string' && Object.hasOwn(data.entries,key),'这条工具偏好已不存在');
            c.requireThat(expectedUpdate===undefined || data.entries[key].updatedAt===expectedUpdate,'这条偏好已变更，请重新查看。');
            delete data.entries[key]; delete data.observed[key];
        });
    }
    return {read,effective,remember,observe,learn,forget};
}
module.exports = {preferenceStore, scalar, repeatable};
