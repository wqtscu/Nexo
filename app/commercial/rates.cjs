'use strict';

// Integer thousandths of one Nexo token per provider token. One million Nexo
// tokens represent CNY 1. The published November tariff includes a 10% markup.
const version = '2026-11-26.1';
const catalog = {
  'deepseek-flash': {input:1100, cached:22, output:4400, peakMultiplier:2},
  'deepseek-v4-pro': {input:4950, cached:165, output:14850, peakMultiplier:2},
  'qwen3.8-flash': {input:880, cached:0, output:2970, peakMultiplier:1},
  'qwen3.8-max': {input:13200, cached:0, output:39600, peakMultiplier:1},
};
const modelIDs = Object.keys(catalog);
const holidays = {
  2026: [['01-01','01-03'],['02-15','02-23'],['04-04','04-06'],['05-01','05-05'],['06-19','06-21'],['09-25','09-27'],['10-01','10-07']],
  2027: [['01-01','01-03'],['02-05','02-13'],['04-03','04-05'],['05-01','05-05'],['06-09','06-09'],['09-15','09-15'],['10-01','10-07']],
};
function peak(at) {
  const shanghai = new Date(at + 8 * 3600000);
  const calendar = holidays[shanghai.getUTCFullYear()];
  // The off-peak tariff protects customers until the new calendar is reviewed.
  if (!calendar || [0,6].includes(shanghai.getUTCDay())) return false;
  const date = shanghai.toISOString().slice(5,10);
  if (calendar.some(([from,to]) => date >= from && date <= to)) return false;
  const hour = shanghai.getUTCHours();
  return (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18);
}
function tariff(model, at) {
  if (!Object.hasOwn(catalog, model)) throw Error('平台仅支持费率表中的模型');
  const rate = catalog[model];
  const factor = peak(at) ? rate.peakMultiplier : 1;
  return {input:rate.input * factor, cached:rate.cached * factor, output:rate.output * factor};
}
function quantity(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw Error('服务商用量不完整，待对账');
  return value;
}
function cost(usage, rate, model) {
  const input = quantity(usage?.prompt_tokens), output = quantity(usage?.completion_tokens);
  const miss = usage.prompt_cache_miss_tokens;
  const detailHit = usage.prompt_tokens_details?.cached_tokens;
  const hit = usage.prompt_cache_hit_tokens ?? detailHit;
  // Beijing Qwen automatic caching requires a common prefix of at least 1024
  // tokens. Short requests may omit details and are provably ineligible.
  const belowMinimum = ['qwen3.8-flash','qwen3.8-max'].includes(model) && input < 1024;
  const cached = quantity(hit ?? (miss != null ? input - quantity(miss) : belowMinimum ? 0 : undefined));
  if (cached > input || (detailHit != null && quantity(detailHit) !== cached) || (miss != null && quantity(miss) !== input - cached) ||
      (usage.total_tokens != null && quantity(usage.total_tokens) !== input + output)) throw Error('服务商用量明细不一致，待对账');
  const milliCredits = (input - cached) * rate.input + cached * rate.cached + output * rate.output;
  return {input, cached, output, milliCredits:quantity(milliCredits)};
}
module.exports = {version,catalog,modelIDs,tariff,cost};
