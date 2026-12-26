'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {readDocument, writeDocument} = require('../workspace/atomic-state.cjs');

const HOUR = 3600000;

function retryAfter(value, now) {
    value = String(value || '').trim();
    if (!value) return 0;
    const end = /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value);
    return Number.isFinite(end) && end <= 8.64e15 && end > now ? end : 0;
}

function waitError(host, entry) {
    return Object.assign(Error(`${host} 暂停访问（HTTP ${entry.status}），可在冷却结束后继续`),
        {code:'OPEN_PDF_COOLDOWN', host, retryAt:entry.until, httpStatus:entry.status});
}

function createCooldowns(root, now = Date.now) {
    const file = path.join(root, 'open-fulltext-cooldowns.json');
    let hosts;
    let chain = Promise.resolve();

    function withHosts(action) {
        const task = chain.then(async () => {
            if (!hosts) {
                try {
                    const {value} = await readDocument(file);
                    if (value.version !== 1 || !value.hosts || Array.isArray(value.hosts) || typeof value.hosts !== 'object') {
                        throw Error('开放来源冷却记录格式无效');
                    }
                    const entries = Object.entries(value.hosts);
                    if (entries.some(([, entry]) => !entry || ![429,503].includes(entry.status) ||
                        !Number.isFinite(entry.until) || !Number.isInteger(entry.attempts) || entry.attempts < 1 || entry.attempts > 5)) {
                        throw Error('开放来源冷却记录格式无效');
                    }
                    hosts = new Map(entries);
                } catch (error) {
                    if (error.code !== 'ENOENT') throw error;
                    hosts = new Map();
                }
            }
            return action();
        });
        chain = task.catch(() => {});
        return task;
    }

    return {
        check(url) {
            const host = new URL(url).hostname;
            return withHosts(() => {
                const entry = hosts.get(host);
                if (entry?.until > now()) throw waitError(host, entry);
            });
        },
        observe(url, response) {
            if (![429, 503].includes(response.status)) return;
            const host = new URL(url).hostname;
            return withHosts(async () => {
                const time = now();
                const previous = hosts.get(host);
                const attempts = previous?.until > time - HOUR ? Math.min(previous.attempts + 1, 5) : 1;
                const delay = Math.min(15 * 60000, (response.status === 429 ? 60000 : 30000) * 2 ** (attempts - 1));
                const until = Math.max(previous?.until || 0, retryAfter(response.headers.get('retry-after'), time) || time + delay);
                const entry = {status:response.status, until, attempts};
                const next = new Map([...hosts].filter(([, item]) => item.until > time - HOUR));
                next.set(host, entry);
                // Keep the live cooldown even if disk writes fail during this request.
                hosts = next;
                await fs.mkdir(root, {recursive:true, mode:0o700});
                await writeDocument(file, JSON.stringify({version:1, hosts:Object.fromEntries(next)}));
                return waitError(host, entry);
            });
        },
    };
}

module.exports = {createCooldowns, retryAfter};
