"""Read-only interpretation is bound to actual public source records, never rendered mark count."""
import copy
import csv
import json
import math
import shutil
import statistics
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'backend'))
import research_engine as research
import table_io as table
import worker
import plot_engine as battery

DEFAULT = json.loads((ROOT/'resources/config-contract.json').read_text())['default']
PRESETS = {item['id']: item for item in json.loads((ROOT/'resources/research/presets.json').read_text())}
PUBLIC = ROOT/'resources/research'

def config(preset):
    return research.merge(DEFAULT, PRESETS[preset]['patch'])

def calculate(preset, cfg=None):
    rows, fields, _ = table.read(PUBLIC/PRESETS[preset]['file'])
    return research.compute(rows, fields, cfg or config(preset))

def description(methods):
    return next(item for item in methods if item['method'] == 'descriptive_summary')

def snapshot(target, preset='scatter', cfg=None, copies=1):
    """Minimal historic artifact has inputs/config and hashes, no new interpretation summary."""
    target.mkdir()
    source = PUBLIC/PRESETS[preset]['file']
    inputs = []
    for i in range(copies):
        raw, meta = f'input-{i}.csv', f'metadata-{i}.json'
        shutil.copy2(source, target/raw)
        shutil.copy2(source.with_suffix('.metadata.json'), target/meta)
        inputs.append({'dataset_id': f'public-{i}', 'data': raw, 'metadata': meta,
                       'input_sha256': table.sha(target/raw), 'metadata_sha256': table.sha(target/meta)})
    (target/'config.json').write_text(json.dumps(cfg or config(preset)))
    project = {'inputs': inputs, 'config': 'config.json', 'config_sha256': table.sha(target/'config.json'),
               'calculations': [], 'calculation_version': 'research-1.0'}
    (target/'project.json').write_text(json.dumps(project))
    return project

def battery_snapshot(target, kind):
    source = ROOT/'resources/samples/binder_cycling.csv' if kind == 'cycling' else ROOT/('resources/samples/lgm50_paired.csv' if kind == 'cycling_ce' else 'resources/faraday_rate_curves.csv')
    cfg = battery.merge_patch(DEFAULT, {'plot_type': kind, 'capacity_unit': 'mAh_g' if kind == 'cycling' else 'mAh', **({'cycles': [2], 'phases': ['discharge']} if kind == 'gcd' else {})})
    rows, meta, _ = battery.load_data(source)
    points, xlabel, ylabel, _ = battery.compute(rows, meta, cfg)
    for point in points: point['source_dataset_id'] = 'public-0'
    project = snapshot(target, cfg=cfg)
    shutil.copy2(source, target/'input-0.csv'); shutil.copy2(source.with_suffix('.metadata.json'), target/'metadata-0.json')
    entry = project['inputs'][0]; entry['input_sha256'] = table.sha(target/'input-0.csv'); entry['metadata_sha256'] = table.sha(target/'metadata-0.json')
    with (target/'plot_data.csv').open('w', newline='') as file:
        writer = csv.DictWriter(file, list(dict.fromkeys(key for point in points for key in point)))
        writer.writeheader(); writer.writerows(points)
    (target/'plot_spec.json').write_text(json.dumps({'xlabel': xlabel, 'ylabel': ylabel, 'plot_type': kind}))
    project.update(plot_data_sha256=table.sha(target/'plot_data.csv'), reproducibility={'plot_spec_sha256': table.sha(target/'plot_spec.json')})
    (target/'project.json').write_text(json.dumps(project))
    return points

class InterpretationTests(unittest.TestCase):
    def test_filtered_iris_statistics_match_only_the_figures_records(self):
        cfg = research.merge(config('scatter'), {'filters': [{'column': 'species', 'op': 'eq', 'value': 'setosa'}]})
        points, _, _, _, methods = calculate('scatter', cfg)
        summary = description(methods)
        self.assertEqual((len(points), summary['selected_rows'], summary['used_rows']), (50, 50, 50))
        self.assertEqual(summary['groups'][0]['values'], ['setosa'])
        rows, _, _ = table.read(PUBLIC/'iris.csv')
        values = [float(row['petal_length_cm']) for row in rows if row['species'] == 'setosa']
        actual = next(item for item in summary['fields'] if item['column'] == 'petal_length_cm')
        for key, value in {'mean': statistics.mean(values), 'median': statistics.median(values), 'sd': statistics.stdev(values)}.items():
            self.assertAlmostEqual(actual[key], value)
        self.assertFalse(summary['inference_performed'])
        self.assertFalse(any('least squares' in item['method'] or 'Pearson' in item['method'] for item in methods))

    def test_missingness_uses_only_mapped_columns_not_unrelated_sex(self):
        _, _, _, _, methods = calculate('raincloud')
        summary = description(methods)
        self.assertEqual((summary['selected_rows'], summary['used_rows'], summary['missing_rows']), (344, 342, 2))
        self.assertEqual(sorted(g['n'] for g in summary['groups']), [68, 123, 151])
        self.assertNotIn('sex', [field['column'] for field in summary['missing_by_field']])

    def test_distribution_summary_counts_observations_not_knots_bins_or_density_points(self):
        for preset in ('ecdf', 'raincloud', 'strip', 'penguin_histogram'):
            with self.subTest(preset=preset):
                points, _, _, _, methods = calculate(preset)
                summary = description(methods)
                self.assertEqual(summary['used_rows'], 342)
                if preset in ('ecdf', 'penguin_histogram'):
                    self.assertNotEqual(len(points), 342)
                self.assertEqual(sum(group['n'] for group in summary['groups']), 342)

    def test_forest_n_is_supplied_estimate_rows_and_sd_is_not_ci(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)/'forest'; snapshot(root, 'forest')
            result = worker.run({'action': 'interpret', 'artifact': str(root)})
            source = result['sources'][0]
            summary = description(source['steps'])
            self.assertEqual(summary['used_rows'], 3)
            self.assertIn('not_underlying_sample_size', summary['n_scope'])
            self.assertEqual(source['declared_statistics']['n_by_species']['Adelie'], 151)
            self.assertIn('NOT a confidence interval', source['declared_statistics']['interval'])
            error = next(field for field in summary['fields'] if field['role'] == 'supplied_error')
            self.assertEqual(error['n'], 3)
            self.assertFalse(any(step.get('confidence_level') for step in source['steps']))

    def test_existing_pearson_and_ols_only_are_reported(self):
        _, _, _, _, methods = calculate('correlation')
        pearson = next(item for item in methods if item['method'] == 'Pearson correlation')
        self.assertEqual(pearson['n'], 150)
        self.assertEqual(len(pearson['coefficients']), 6)
        self.assertTrue(all(-1 <= pair['r'] <= 1 for pair in pearson['coefficients']))
        self.assertFalse(pearson['significance_test'])
        _, _, _, _, methods = calculate('regression')
        fits = [step for step in methods if 'least squares' in step['method']]
        self.assertTrue(fits)
        self.assertTrue(all(step['n'] > 2 and 'no confidence interval' in step['method'] for step in fits))

    def test_old_artifact_is_recomputed_read_only_without_a_render(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)/'old'
            cfg = research.merge(config('scatter'), {'filters': [{'column': 'species', 'op': 'eq', 'value': 'virginica'}]})
            snapshot(root, cfg=cfg)
            before = {file.name: table.sha(file) for file in root.iterdir()}
            result = worker.run({'action': 'interpret', 'artifact': str(root)})
            after = {file.name: table.sha(file) for file in root.iterdir()}
            self.assertEqual(before, after)
            self.assertEqual(result['scope'], 'figure')
            self.assertTrue(result['available'])
            self.assertEqual(description(result['sources'][0]['steps'])['used_rows'], 50)
            self.assertFalse((root/'figure.svg').exists())
            payload = json.dumps(result)
            for forbidden in ('source_row', 'omitted_rows', 'raw_rows', str(root)):
                self.assertNotIn(forbidden, payload)

    def test_snapshot_rejects_changed_input_config_and_traversal(self):
        for bad in ('data', 'config', 'path', 'hash'):
            with self.subTest(bad=bad), tempfile.TemporaryDirectory() as temp:
                root = Path(temp)/'saved'; manifest = snapshot(root)
                if bad == 'data': (root/'input-0.csv').write_text((root/'input-0.csv').read_text()+'\n')
                elif bad == 'config': (root/'config.json').write_text((root/'config.json').read_text()+' ')
                else:
                    if bad == 'path': manifest['inputs'][0]['data'] = '../outside.csv'; shutil.copy2(PUBLIC/'iris.csv', root.parent/'outside.csv')
                    else: manifest['inputs'][0].pop('input_sha256')
                    (root/'project.json').write_text(json.dumps(manifest))
                with self.assertRaisesRegex(ValueError, '校验|快照'):
                    worker.run({'action': 'interpret', 'artifact': str(root)})

    def test_multiple_sources_remain_separate_not_pooled(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)/'multi'; snapshot(root, copies=2)
            result = research.interpret({'artifact': str(root)})
            self.assertEqual([src['dataset_id'] for src in result['sources']], ['public-0', 'public-1'])
            self.assertEqual([description(src['steps'])['used_rows'] for src in result['sources']], [150, 150])
            self.assertEqual(result['source_count'], 2)

    def test_whole_dataset_has_explicit_scope_and_per_column_denominators(self):
        result = worker.run({'action': 'interpret', 'path': str(PUBLIC/'penguins.csv')})
        self.assertEqual(result['scope'], 'dataset')
        step = result['sources'][0]['steps'][0]
        self.assertEqual(step['input_rows'], 344)
        columns = {item['column']: item for item in step['fields']}
        self.assertEqual(columns['body_mass_g']['n'], 342)
        self.assertEqual(columns['year']['n'], 344)
        self.assertEqual(columns['body_mass_g']['missing'], 2)
        self.assertFalse(step['fit_performed'])
        self.assertIn('no figure filters', result['data_scope'])

    def test_old_battery_method_only_does_not_claim_numeric_results(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)/'battery'; manifest = snapshot(root, cfg=DEFAULT)
            manifest['calculations'] = {'capacity': 'recorded measurement', 'gcd': 'CC only', 'untrusted': 'never expose'}
            (root/'project.json').write_text(json.dumps(manifest))
            result = research.interpret({'artifact': str(root)})
            self.assertFalse(result['available'])
            self.assertIn('method declarations only', result['data_scope'])
            self.assertNotIn('never expose', json.dumps(result))
            self.assertFalse(any('fields' in step for step in result['sources'][0]['steps']))

    def test_real_battery_curves_use_verified_plot_coordinates_and_endpoints(self):
        for kind in ('cycling', 'rate', 'gcd', 'cycling_ce'):
            with self.subTest(kind=kind), tempfile.TemporaryDirectory() as temp:
                root = Path(temp)/kind; points = battery_snapshot(root, kind)
                before = {file.name: table.sha(file) for file in root.iterdir()}
                result = worker.run({'action': 'interpret', 'artifact': str(root)})
                self.assertTrue(result['available'])
                summary = result['sources'][0]['steps'][0]
                self.assertEqual(summary['method'], 'plotted_coordinate_summary')
                self.assertEqual(summary['used_rows'], len(points))
                self.assertIn('not_independent_samples', summary['n_scope'])
                for group in summary['groups']:
                    actual = [point for point in points if point['series'] == group['values'][0] and point.get('axis', 'left') == group['axis']]
                    for field in group['fields']:
                        values = [point[field['column']] for point in actual]
                        self.assertEqual(field['first'], values[0]); self.assertEqual(field['last'], values[-1])
                        self.assertEqual(field['min'], min(values)); self.assertEqual(field['max'], max(values))
                        self.assertAlmostEqual(field['mean'], statistics.mean(values))
                        self.assertNotIn('sd', field)
                    if group['axis'] == 'right': self.assertEqual(group['y_label'], 'Coulombic efficiency (%)')
                self.assertEqual(before, {file.name: table.sha(file) for file in root.iterdir()})
                if kind == 'gcd':
                    self.assertEqual(len(summary['groups']), 1)
                    self.assertEqual(summary['groups'][0]['y_label'], 'Voltage (V)')

    def test_battery_interpretation_refuses_changed_plotted_values_or_axis_spec(self):
        for name in ('plot_data.csv', 'plot_spec.json'):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as temp:
                root = Path(temp)/'rate'; battery_snapshot(root, 'rate')
                (root/name).write_text((root/name).read_text()+' ')
                with self.assertRaisesRegex(ValueError, '校验失败'):
                    research.interpret({'artifact': str(root)})

    def test_sample_sd_undefined_for_one_value_and_numerical_extremes_are_finite(self):
        row = table.read(PUBLIC/'iris.csv')[0][0]
        one = table.numeric_summary([row['sepal_length_cm']])
        self.assertEqual(one['n'], 1); self.assertIsNone(one['sd'])
        self.assertIsNone(table.numeric_summary([])['mean'])
        # Opposite finite extremes can make SD overflow; it stays unavailable, never infinity.
        extreme = table.numeric_summary([sys.float_info.max, -sys.float_info.max])
        self.assertEqual(extreme['mean'], 0)
        self.assertTrue(all(not isinstance(v, float) or math.isfinite(v) for v in extreme.values()))
        with self.assertRaises(ValueError): table.numeric_summary([float('nan')])

if __name__ == '__main__': unittest.main(verbosity=2)
