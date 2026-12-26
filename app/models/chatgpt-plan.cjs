'use strict';

const resource = 'https://api.openai.com/v1';
const scope = 'chatgpt.tokens.use.direct';
const usageURL = 'https://chatgpt.com/settings/usage';
const errors = {
    subscription_sharing_user_not_eligible: '当前 ChatGPT 账户或工作区无法在 Nexo 使用套餐额度。',
    subscription_sharing_usage_limit_exceeded: '已达到 ChatGPT 对 Nexo 的使用限制。可在 ChatGPT 的「设置 → 使用情况」查看额度。',
    subscription_sharing_usage_unavailable: '暂时无法核对 ChatGPT 套餐用量，请稍后重试。',
    subscription_sharing_unsupported_capability: '当前 ChatGPT 模型或套餐不支持这项请求。请检查所选模型。',
    subscription_sharing_route_not_supported: '当前接口尚未开放 ChatGPT 套餐用量。',
    subscription_sharing_invalid_user: 'ChatGPT 登录已失效，请在 Nexo 重新登录。',
    subscription_sharing_user_unavailable: '暂时无法访问 ChatGPT 账户或工作区，请稍后重试。',
    chatpass_v2_scope_not_authorized: 'ChatGPT 尚未授权此操作。请在设置中检查套餐权限。',
    chatpass_v2_invalid_authorization_context: 'ChatGPT 尚未授权此操作。请在设置中检查套餐权限。',
};

function planError(detail, status, requestID) {
    const supplied = detail?.code;
    const code = Object.hasOwn(errors, supplied) ? supplied : 'CHATGPT_HTTP_ERROR';
    const messages = {
        400: 'ChatGPT 无法处理请求。请检查所选模型和任务输入。',
        401: 'ChatGPT 拒绝了此次授权。请在 Nexo 重新连接账户。',
        403: 'ChatGPT 暂未允许此账户或当前环境使用套餐额度。',
        429: errors.subscription_sharing_usage_limit_exceeded,
        503: errors.subscription_sharing_usage_unavailable,
    };
    const safeID = typeof requestID === 'string' && /^[\w-]{1,100}$/.test(requestID) ? requestID : undefined;
    return Object.assign(new Error(errors[code] || messages[status] || 'ChatGPT 请求未完成，请稍后重试。'),
        {code, status, requestID: safeID});
}

async function httpError(response) {
    const detail = await response.json().catch(() => ({}));
    return planError(detail?.error, response.status, response.headers.get('x-request-id'));
}

function isPlanError(error) {
    return error?.code === 'CHATGPT_HTTP_ERROR' || Object.hasOwn(errors, error?.code);
}

module.exports = {resource, scope, usageURL, planError, httpError, isPlanError};
