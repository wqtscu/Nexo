'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {resource, scope, usageURL, httpError, planError} = require('./chatgpt-plan.cjs');
const {chatGPTModel} = require('./model-options.cjs');

const issuer = 'https://auth.openai.com';
const authorizeEndpoint = issuer + '/api/accounts/authorize';
const tokenEndpoint = issuer + '/api/accounts/oauth/token';
const metadataEndpoint = issuer + '/.well-known/openid-configuration';
const callback = '/auth/callback';
const scopes = ['openid', 'profile', 'email', 'offline_access', 'resource.invoke', scope].join(' ');
const refreshErrors = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']);
const issuedClient = value => typeof value === 'string' && /^oaiapp_[a-zA-Z0-9_-]{4,240}$/.test(value);
const opaque = () => crypto.randomBytes(32).toString('base64url');
const validToken = value => typeof value === 'string' && value.length > 0 && value.length <= 65536 && /^[A-Za-z0-9._~+/=-]+$/.test(value);

function protectedFile(file) {
    if (process.platform === 'win32') return require('../runtime/windows-accounts.cjs').create(file);
    const empty = {schema: 1, hostID: '', activeID: '', accounts: []};
    let document = empty, issue = '';
    try {
        const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        try {
            const stat = fs.fstatSync(fd);
            if (!stat.isFile() || stat.size > 3 * 1024 ** 2 || (stat.mode & 0o077) || stat.uid !== process.getuid?.()) throw Error('unsafe credentials file');
            const value = JSON.parse(fs.readFileSync(fd, 'utf8'));
            if (value.schema !== 1 || !Array.isArray(value.accounts) || !/^urn:uuid:[a-f\d-]{36}$/.test(value.hostID)) throw Error('invalid credentials file');
            document = value;
        } finally { fs.closeSync(fd); }
    } catch (error) {
        if (error.code !== 'ENOENT') issue = '无法读取 ChatGPT 登录记录。请检查其本机访问权限。';
    }
    return {get: () => document, issue, save(value) {
        if (issue) throw Error(issue);
        fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700});
        const temp = file + '.' + crypto.randomUUID() + '.tmp';
        try {
            fs.writeFileSync(temp, JSON.stringify(value) + '\n', {mode: 0o600, flag: 'wx'});
            fs.renameSync(temp, file);
            document = value;
        } finally { fs.rmSync(temp, {force: true}); }
    }};
}

function ownedEndpoint(value) {
    const url = new URL(value);
    if (url.origin !== issuer || url.username || url.password || url.hash || url.search) throw Error('ChatGPT 登录服务配置无效。');
    return url.href;
}

function verifyIDToken(token, keys, clientID, nonce, now) {
    if (!validToken(token)) throw Error('登录未返回有效的 ChatGPT 身份。');
    try {
        const parts = token.split('.');
        if (parts.length !== 3 || !parts.every(part => /^[\w-]+$/.test(part))) throw Error();
        const [header, claims] = parts.slice(0, 2).map(part => JSON.parse(Buffer.from(part, 'base64url')));
        const jwk = keys.find(key => key.kid === header.kid && key.kty === 'RSA' && (!key.alg || key.alg === 'RS256') && (!key.use || key.use === 'sig'));
        if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !jwk) throw Error();
        if (!crypto.verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), crypto.createPublicKey({key: jwk, format: 'jwk'}), Buffer.from(parts[2], 'base64url'))) throw Error();
        const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
        if (claims.iss !== issuer || !audience.includes(clientID) || ((audience.length > 1 || claims.azp !== undefined) && claims.azp !== clientID)
            || !Number.isFinite(claims.exp) || claims.exp * 1000 <= now || claims.nonce !== nonce || typeof claims.sub !== 'string' || !claims.sub) throw Error();
        return claims;
    } catch { throw Error('无法验证 ChatGPT 返回的账户身份，请重新登录。'); }
}

function tokenSet(body, now, previous) {
    const granted = typeof body.scope === 'string' ? body.scope.trim().split(/\s+/) : previous?.scopes || [];
    if (!granted.includes(scope)) return null;
    if (body.token_type?.toLowerCase() !== 'bearer' || !validToken(body.access_token) || !validToken(body.refresh_token)
        || !Number.isFinite(body.expires_in) || body.expires_in <= 0 || body.expires_in > 86400) throw Error('ChatGPT 返回的授权信息不完整。');
    return {accessToken: body.access_token, refreshToken: body.refresh_token, scopes: granted, expiresAt: now + body.expires_in * 1000};
}

function createChatGPTAccount({file, openBrowser, online, transport = (...args) => fetch(...args), now = Date.now}) {
    const vault = protectedFile(file), renewals = new Map(), limited = new Set(), signingOut = new Set();
    let pending = null, notice = '', closed = false;
    const account = id => vault.get().accounts.find(item => item.id === id);
    const active = () => account(vault.get().activeID);
    const availableModels = () => active()?.tokens ? active().models || [] : [];

    function replace(value, activate = false) {
        const doc = vault.get(), prior = account(value.id);
        vault.save({...doc, activeID: activate ? value.id : doc.activeID,
            accounts: prior ? doc.accounts.map(item => item.id === value.id ? value : item) : [...doc.accounts, value]});
    }

    function status() {
        return {available: !vault.issue, activeID: vault.get().activeID, waiting: Boolean(pending), notice: vault.issue || notice, usageURL,
            limited: limited.has(vault.get().activeID), accounts: vault.get().accounts.map(({id, label, email, tokens, signedIn}) => ({id, label, email,
                connected: Boolean(tokens), signedIn: Boolean(signedIn || tokens)}))};
    }

    function request(url, args = {}, signal) {
        const timeout = AbortSignal.timeout(15000);
        return transport(url, {...args, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout})
            .catch(() => { signal?.throwIfAborted(); throw Error('无法连接 ChatGPT，请检查网络后重试。'); });
    }

    function post(url, fields, signal) {
        return request(url, {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'},
            body: new URLSearchParams(fields)}, signal);
    }

    async function configuration(signal) {
        const reply = await request(metadataEndpoint, {}, signal);
        if (!reply.ok) throw Error('暂时无法读取 ChatGPT 的登录配置。');
        const config = await reply.json();
        if (config.issuer !== issuer) throw Error('ChatGPT 登录服务配置无效。');
        return config;
    }

    async function exchange(fields, signal) {
        const reply = await post(tokenEndpoint, {...fields, resource}, signal);
        const body = await reply.json().catch(() => ({}));
        if (!reply.ok) throw Object.assign(Error('ChatGPT 授权未完成，请重新连接。'), {expired: refreshErrors.has(body.error)});
        return body;
    }

    async function modelCatalog(token, signal) {
        const reply = await request(resource + '/models', {headers: {Authorization: 'Bearer ' + token}}, signal);
        if (!reply.ok) throw await httpError(reply);
        const body = await reply.json();
        if (!Array.isArray(body.models)) throw Error('ChatGPT 尚未返回可用模型。');
        const models = new Map();
        for (const item of body.models) {
            const model = item?.visibility === 'list' && chatGPTModel('chatgpt:' + item.slug);
            if (!model || typeof item.slug !== 'string' || typeof item.display_name !== 'string' || !item.display_name.trim()) continue;
            models.set(model.id, {...model, title: item.display_name.slice(0, 90)});
        }
        if (!models.size) throw Error('此 ChatGPT 账户暂时没有可在 Nexo 使用的模型。');
        return [...models.values()];
    }

    function end(attempt, message) {
        if (pending !== attempt) return;
        pending = null;
        clearTimeout(attempt.timer);
        attempt.server.close();
        attempt.controller.abort();
        notice = message;
    }

    function page(response, statusCode, message) {
        response.writeHead(statusCode, {'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', Connection: 'close'});
        response.end(message);
    }

    async function complete(attempt, incoming, response) {
        const origin = new URL(attempt.redirect);
        const url = new URL(incoming.url, origin);
        if (incoming.method !== 'GET' || incoming.headers.host !== origin.host || url.pathname !== callback || url.origin !== origin.origin) {
            page(response, 404, 'Nexo sign-in callback.'); return;
        }
        const params = url.searchParams, returned = params.get('state');
        if (pending !== attempt || attempt.processing || params.getAll('state').length !== 1 || typeof returned !== 'string' ||
            Buffer.byteLength(returned) !== Buffer.byteLength(attempt.state) || !crypto.timingSafeEqual(Buffer.from(attempt.state), Buffer.from(returned))) {
            page(response, 400, 'This Nexo sign-in request is no longer valid.'); return;
        }
        if (params.has('error')) {
            page(response, 200, '授权未完成。请返回 Nexo。'); end(attempt, 'ChatGPT 登录或授权已取消。'); return;
        }
        const client = params.get('client_id'), clientID = attempt.previous?.clientID || client, code = params.get('code');
        if (!issuedClient(clientID) || (client && client !== clientID) || params.getAll('client_id').length > 1 ||
            params.getAll('code').length !== 1 || !code || code.length > 4096) {
            page(response, 400, 'ChatGPT did not return a valid registration.'); end(attempt, 'ChatGPT 未返回完整的登录授权。'); return;
        }
        attempt.processing = true;
        const signal = attempt.controller.signal;
        try {
            const body = await exchange({grant_type: 'authorization_code', client_id: clientID, code, code_verifier: attempt.verifier, redirect_uri: attempt.redirect}, signal);
            const config = await configuration(signal);
            const responseKeys = await request(ownedEndpoint(config.jwks_uri), {}, signal);
            if (!responseKeys.ok) throw Error('无法读取 ChatGPT 身份验证信息。');
            const claims = verifyIDToken(body.id_token, (await responseKeys.json()).keys, clientID, attempt.nonce, now());
            if (attempt.previous && claims.sub !== attempt.previous.subject) throw Error('请选择此注册原来关联的 ChatGPT 账户。');
            const existing = vault.get().accounts.find(item => item.clientID === clientID);
            if (existing && existing.subject !== claims.sub) throw Error('ChatGPT 账户与已保存的登录信息不一致。');
            const tokens = tokenSet(body, now());
            const email = typeof claims.email === 'string' ? claims.email.slice(0, 200) : '';
            const value = {id: existing?.id || crypto.randomUUID(), clientID, subject: claims.sub, email, idTokenHint: body.id_token,
                label: existing?.label || `账户 ${vault.get().accounts.length + 1}`, signedIn: true, tokens, models: []};
            signal.throwIfAborted();
            replace(value, true);
            page(response, 200, '已连接 ChatGPT。请返回 Nexo。');
            if (tokens) {
                try { const models = await modelCatalog(tokens.accessToken, signal); signal.throwIfAborted(); replace({...value, models}); }
                catch (error) { end(attempt, error.message); return; }
            }
            end(attempt, tokens ? 'ChatGPT 额度已授权。' : '已登录 ChatGPT，可单独授权使用套餐额度。');
        } catch (error) {
            if (!response.headersSent) page(response, 400, 'ChatGPT 授权未完成。请返回 Nexo。');
            end(attempt, error.message);
        }
    }

    function requireOnline() {
        if (closed || !online()) throw Error('请在模型设置中启用云端模型联网。');
    }

    async function begin({id, consent = false} = {}) {
        requireOnline();
        if (vault.issue) throw Error(vault.issue);
        if (pending || renewals.size || signingOut.size) throw Error('ChatGPT 正在处理另一项登录请求。');
        const previous = id ? account(id) : undefined;
        if (id && !previous) throw Error('找不到此 ChatGPT 账户。');
        const doc = vault.get();
        if (!doc.hostID) vault.save({...doc, hostID: 'urn:uuid:' + crypto.randomUUID()});
        const attempt = {previous, state: opaque(), nonce: opaque(), verifier: opaque(), controller: new AbortController()};
        attempt.server = http.createServer({maxHeaderSize: 8192, requestTimeout: 20000}, (req, res) => {
            complete(attempt, req, res).catch(() => { if (!res.headersSent) page(res, 400, 'Invalid Nexo sign-in callback.'); });
        });
        attempt.server.maxConnections = 8;
        pending = attempt;
        notice = '请在浏览器完成 ChatGPT 登录。';
        attempt.timer = setTimeout(() => end(attempt, '登录已超时，可以重新连接。'), 5 * 60_000);
        attempt.timer.unref();
        try {
            await new Promise((resolve, reject) => {
                attempt.server.once('error', reject);
                attempt.server.listen(0, '127.0.0.1', resolve);
            });
            attempt.controller.signal.throwIfAborted();
            attempt.redirect = `http://127.0.0.1:${attempt.server.address().port}${callback}`;
            const url = new URL(authorizeEndpoint);
            url.search = new URLSearchParams({client_id: previous?.clientID || 'dynamic_agent_client',
                ...(previous ? {} : {agent_name_hint: 'Nexo'}), ...(consent ? {prompt: 'consent'} : {}),
                ...(previous?.signedIn && validToken(previous.idTokenHint) ? {id_token_hint: previous.idTokenHint} : {}),
                ext_agent_host_id: vault.get().hostID, response_type: 'code', redirect_uri: attempt.redirect, scope: scopes,
                resource, state: attempt.state, nonce: attempt.nonce, code_challenge_method: 'S256',
                code_challenge: crypto.createHash('sha256').update(attempt.verifier).digest('base64url')});
            if (await openBrowser(url.href) === false) throw Error('无法打开 ChatGPT 的登录页面。');
            return status();
        } catch {
            end(attempt, '无法启动 ChatGPT 登录，请重试。');
            throw Error(notice);
        }
    }

    function requireActive(id, model) {
        requireOnline();
        const value = active();
        if (pending) throw Error('请先完成当前 ChatGPT 登录。');
        if (!value?.tokens || value.id !== id || signingOut.has(id)) throw Error('请在「模型与连接」连接 ChatGPT 并授权使用额度。');
        if (model && !availableModels().some(item => item.id === model)) throw Error('请为当前 ChatGPT 账户选择可用的模型。');
        return value;
    }

    async function access(id, model, signal) {
        const value = requireActive(id, model);
        const {tokens} = value;
        signal?.throwIfAborted();
        if (tokens.expiresAt - now() > 60000) return tokens.accessToken;
        if (!renewals.has(id)) {
            const renewal = (async () => {
                try {
                    const body = await exchange({grant_type: 'refresh_token', client_id: value.clientID, refresh_token: tokens.refreshToken});
                    const next = tokenSet(body, now(), tokens);
                    if (closed || account(id) !== value) throw Error('ChatGPT 账户已切换。');
                    replace({...value, tokens: next, signedIn: Boolean(next), idTokenHint: next ? value.idTokenHint : undefined});
                    if (!next) throw Error('ChatGPT 额度授权已移除，请重新连接。');
                    return next.accessToken;
                } catch (error) {
                    if (error.expired && !closed && account(id) === value) replace({...value, tokens: null, idTokenHint: undefined, signedIn: false, models: []});
                    throw error;
                }
            })();
            renewals.set(id, renewal);
            renewal.finally(() => renewals.delete(id)).catch(() => {});
        }
        const token = await renewals.get(id);
        signal?.throwIfAborted();
        requireActive(id, model);
        return token;
    }

    async function reloadModels() {
        const id = active()?.id;
        const token = await access(id);
        const models = await modelCatalog(token);
        const value = requireActive(id);
        replace({...value, models});
        limited.delete(id);
        notice = '';
        return status();
    }

    async function select(id) {
        if (pending || renewals.size || signingOut.size) throw Error('请先完成当前 ChatGPT 登录或刷新。');
        const value = account(id);
        if (!value) throw Error('找不到此 ChatGPT 账户。');
        const refresh = id !== vault.get().activeID && value.tokens && online();
        replace(refresh ? {...value, models: []} : value, true);
        notice = '';
        if (refresh) {
            try { await reloadModels(); }
            catch (error) { if (active()?.id === id) notice = error.message; }
        }
        return status();
    }

    async function logout(id) {
        if (pending || renewals.size || signingOut.size) throw Error('请先完成当前 ChatGPT 登录或刷新。');
        const doc = vault.get(), value = account(id), token = value?.tokens?.refreshToken;
        if (!value) throw Error('找不到此 ChatGPT 账户。');
        signingOut.add(id);
        let revoked = !token;
        try {
            if (token && online()) {
                const signal = AbortSignal.timeout(9000);
                try {
                    const config = await configuration(signal), endpoint = ownedEndpoint(config.revocation_endpoint);
                    const response = await post(endpoint, {token, token_type_hint: 'refresh_token', client_id: value.clientID}, signal);
                    revoked = response.ok;
                } catch { /* The local session can still end. */ }
            }
            vault.save({...doc, activeID: id === doc.activeID ? '' : doc.activeID,
                accounts: doc.accounts.map(row => row === value ? {...value, tokens: null, idTokenHint: undefined, signedIn: false, models: []} : row)});
            limited.delete(id);
        } finally {
            signingOut.delete(id);
        }
        notice = revoked ? '已退出此 ChatGPT 账户。' : '已从本机退出。可在 ChatGPT 设置中断开 Nexo 的访问。';
        return status();
    }

    function credential(model) {
        const id = active()?.id;
        requireActive(id, model);
        if (limited.has(id)) throw planError({code: 'subscription_sharing_usage_limit_exceeded'}, 429);
        function checkChatGPTRetry(token) {
            const {tokens} = requireActive(id, model);
            if (limited.has(id)) throw planError({code: 'subscription_sharing_usage_limit_exceeded'}, 429);
            return !closed && tokens.accessToken === token && tokens.expiresAt > now();
        }
        return {chatGPTToken: signal => access(id, model, signal), checkChatGPTRetry, onPlanError: error => {
            const value = active();
            if (value?.id !== id) return;
            notice = error.message;
            if (error.code === 'subscription_sharing_usage_limit_exceeded' || error.status === 429) limited.add(id);
            if (error.code === 'subscription_sharing_invalid_user' && value.tokens) replace({...value, tokens: null, idTokenHint: undefined, signedIn: false, models: []});
        }};
    }

    return {status, availableModels, begin, reloadModels, select, logout, credential,
        cancel: () => { if (pending) end(pending, 'ChatGPT 登录已取消。'); return status(); },
        close: () => { closed = true; if (pending) end(pending, ''); }};
}

module.exports = {createChatGPTAccount, verifyIDToken};
