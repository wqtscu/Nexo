'use strict';

// Only deterministic aggregates reach the model; the full report remains local.
const STEP_KEYS = new Set(('method scope data_scope n_scope selected_rows input_rows used_rows missing_rows sd_ddof numeric_field_count non_numeric_field_count fields_truncated groups_truncated group_count missing_fields_truncated inference_performed fit_performed policy series n error sort_x slope intercept r_squared missing significance_test coefficient_count coefficients_truncated aggregation missing_cells unique_values normalization smoothing jitter measured_values_unchanged median q1 q3 kde_bandwidth kde_evaluation_points estimate_column interval error_column lower_column upper_column confidence_level bins id source label x_scale x_offset y_scale y_offset omitted_count x_label y_label endpoint_order baseline peak_count fit_count wavelength_angstrom rietveld image_width image_height denoise threshold_normalized area_fraction pixel_size unit mean_equivalent_diameter difference_rms').split(' '));
const FIELD_KEYS = new Set('column role n missing min max mean median sd first last'.split(' '));
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function scalar(value, limit = 240) {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.slice(0, limit);
  if (typeof value === 'number') return Number.isFinite(value) ? Number(value.toPrecision(9)) : null;
  return undefined;
}
function pick(source, keys, limit = 240) {
  if (!object(source)) return {};
  return Object.fromEntries(Object.entries(source).filter(([key]) => keys.has(key)).map(([key, value]) => [key, scalar(value, limit)]).filter(([, value]) => value !== undefined));
}
function records(value, limit, fn) { return Array.isArray(value) ? value.filter(object).slice(0, limit).map(fn) : []; }
function fields(value) { return records(value, 8, item => pick(item, FIELD_KEYS)); }
function strings(value, limit = 12) { return Array.isArray(value) ? value.slice(0, limit).map(v => scalar(v, 120)).filter(v => v !== undefined) : []; }
function step(value) {
  const out = pick(value, STEP_KEYS);
  if (Array.isArray(value.fields)) out.fields = fields(value.fields);
  if (Array.isArray(value.group_by)) out.group_by = strings(value.group_by);
  if (Array.isArray(value.groups)) {
    out.groups = records(value.groups, 8, group => {
      const item = pick(group, new Set(['n', 'category', 'mean', 'error_value', 'fields_truncated', 'axis', 'derived', 'x_label', 'y_label']));
      if (Array.isArray(group.values)) item.values = strings(group.values);
      if (Array.isArray(group.fields)) item.fields = fields(group.fields).slice(0, 4);
      if (Array.isArray(group.coefficients)) item.coefficients = records(group.coefficients, 1, v => pick(v, new Set(['x_column','y_column','r'])));
      if (object(group.fit)) {
        item.fit = pick(group.fit,new Set('x_column y_column degree basis b0 b1 b2 x_center x_scale x_min x_max x_unit coefficient_unit original_x_slope original_x_intercept residual_df rmse mean_residual r_squared'.split(' ')));
        item.fit.validation = pick(group.fit.validation,new Set('status method note folds rows rmse mae'.split(' ')));
      }
      return item;
    });
    if (value.groups.length > 8) out.groups_truncated = true;
  }
  if (Array.isArray(value.missing_by_field)) out.missing_by_field = records(value.missing_by_field, 12, v => pick(v, new Set(['column', 'missing'])));
  if (Array.isArray(value.coefficients)) {
    out.coefficients = records(value.coefficients, 24, v => pick(v, new Set(['x_column', 'y_column', 'r'])));
    if (value.coefficients.length > 24) out.coefficients_truncated = true;
  }
  if (Array.isArray(value.filters)) out.filters = records(value.filters, 12, v => ({...pick(v, new Set(['column', 'op'])), value: Array.isArray(v.value) ? strings(v.value) : scalar(v.value)}));
  return out;
}
function source(value) {
  const out = pick(value, new Set(['dataset_id', 'title', 'license', 'derived', 'steps_truncated']));
  if (typeof value.source_url === 'string') out.source_url = value.source_url.slice(0, 500);
  out.steps = records(value.steps, 32, step);
  if (Array.isArray(value.steps) && value.steps.length > 32) out.steps_truncated = true;
  if (object(value.declared_statistics)) {
    out.declared_statistics = pick(value.declared_statistics, new Set(['estimate', 'interval', 'missing']), 400);
    if (object(value.declared_statistics.n_by_species)) {
      out.declared_statistics.n_by_species = Object.fromEntries(Object.entries(value.declared_statistics.n_by_species).slice(0, 8).filter(([, n]) => Number.isSafeInteger(n) && n >= 0).map(([name, n]) => [name.slice(0, 120), n]));
    }
  }
  if(object(value.query_catalog)){out.query_catalog={fields:records(value.query_catalog.fields,40,v=>({...pick(v,new Set(['column','numeric','categories_truncated'])),...(Array.isArray(v.categories)?{categories:strings(v.categories,8)}:{})})),fields_truncated:value.query_catalog.fields_truncated===true,methods:strings(value.query_catalog.methods,8)};}
  return out;
}

function buildInterpretationContext(report, {maxChars = 9000} = {}) {
  if (!Number.isSafeInteger(maxChars) || maxChars < 512 || maxChars > 16000) throw new RangeError('Interpretation budget must be 512–16000 characters');
  if (!object(report) || report.schema_version !== 1 || !['figure', 'dataset'].includes(report.scope)) {
    return {schema_version: 1, available: false, limitations: ['No verified interpretation report is available; do not invent numerical findings.']};
  }
  const out = pick(report, new Set(['schema_version', 'scope', 'plot_type', 'available', 'data_scope', 'source_count', 'sources_truncated']));
  out.available = report.available === true;
  out.numeric_precision = 'up to 9 significant digits';
  out.sources = records(report.sources, 4, source);
  out.limitations = Array.isArray(report.limitations) ? report.limitations.filter(x => typeof x === 'string').slice(0, 8).map(x => x.slice(0, 420)) : [];
  if (Array.isArray(report.sources) && report.sources.length > 4) out.sources_truncated = true;
  const size = () => JSON.stringify(out).length;
  if (size() <= maxChars) return out;
  out.context_truncated = true;
  for(const src of [...out.sources].reverse()){if(size()<=maxChars)return out;if(src.query_catalog){delete src.query_catalog;src.query_catalog_omitted=true;}}
  // Preserve summary counts/field statistics before optional subgroup detail.
  for (const key of ['missing_by_field', 'groups', 'coefficients', 'filters']) {
    for (const src of [...out.sources].reverse()) for (const item of [...src.steps].reverse()) {
      if (size() <= maxChars) return out;
      if (key === 'groups' && Array.isArray(item.groups)) {
        while (item.groups.length > 1 && size() > maxChars) { item.groups.pop(); item.groups_truncated = true; item.details_omitted = true; }
      } else if (key in item) { delete item[key]; item.details_omitted = true; }
    }
  }
  for (const src of [...out.sources].reverse()) {
    while (src.steps.length > 1 && size() > maxChars) {
      const candidates = src.steps.map((item, index) => /^(dataset_descriptive_summary|descriptive_summary|plotted_coordinate_summary)$/.test(item.method || '') ? -1 : index).filter(index => index >= 0);
      src.steps.splice(candidates.length ? candidates.at(-1) : src.steps.length - 1, 1);
      src.steps_truncated = true;
    }
  }
  while (out.sources.length && size() > maxChars) { out.sources.pop(); out.sources_truncated = true; }
  if (!out.sources.length) out.available = false;
  if (size() > maxChars) {
    return {schema_version: 1, scope: report.scope, available: false, context_truncated: true,
      limitations: ['The verified report exceeds the context budget. No numerical summary is attached; do not infer findings.']};
  }
  return out;
}
module.exports = {buildInterpretationContext};
