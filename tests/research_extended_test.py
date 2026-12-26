"""Scientific and editable-export checks for distribution and estimate plots."""
import copy
import csv
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'backend'))
import research_engine as research
import table_io
from exporter import bundle, verified

DEFAULT = json.loads((ROOT/'resources/config-contract.json').read_text())['default']


class ScientificCalculationTests(unittest.TestCase):
    def calculate(self, rows, patch):
        return research.compute(rows, list(rows[0]), research.merge(DEFAULT, patch))

    def test_box_and_violin_use_explicit_horizontal_categories(self):
        rows = [{'cultivar': cultivar, 'percent': value} for cultivar, values in [('1', [11, 12]), ('2', [13, 14])]
                for value in values]
        for kind in ('box', 'violin'):
            with self.subTest(kind=kind):
                patch = {'plot_type': kind, 'mapping': {'x': 'cultivar', 'y': ['percent']}}
                config = research.merge(DEFAULT, patch)
                self.assertIsNone(config['mapping']['x'])
                self.assertEqual(config['mapping']['group'], 'cultivar')
                points, _, _, _, methods = self.calculate(rows, patch)
                self.assertEqual(sorted({point['series'] for point in points}), ['1', '2'])
                summary = next(method for method in methods if method['method'] == 'descriptive_summary')
                self.assertEqual([group['n'] for group in summary['groups']], [2, 2])
                patch['mapping']['group'] = 'percent'
                with self.assertRaisesRegex(ValueError, '只支持一个横轴分组字段'):
                    research.merge(DEFAULT, patch)

    def test_ecdf_exact_ties_normalization_and_group_sizes(self):
        rows = [{'value': v, 'group': 'A'} for v in [2, 1, 2, 4]] + [{'value': 7, 'group': 'B'}]
        points, xlabel, ylabel, _, methods = self.calculate(rows, {'plot_type': 'ecdf', 'mapping': {'y': ['value'], 'group': 'group'}})
        a = [p for p in points if p['series'] == 'A']
        self.assertEqual([p['x'] for p in a], [1, 2, 4])
        self.assertEqual([p['y'] for p in a], [.25, .75, 1])
        self.assertEqual([p['count'] for p in a], [1, 2, 1])
        self.assertEqual([p['cumulative_count'] for p in a], [1, 3, 4])
        self.assertTrue(all(p['n'] == 4 for p in a))
        self.assertEqual(points[-1]['y'], 1)
        self.assertEqual(points[-1]['n'], 1)
        self.assertEqual((xlabel, ylabel), ('value', 'Cumulative probability'))
        self.assertFalse(methods[-1]['smoothing'])

    def test_jitter_is_deterministic_and_never_changes_measurements(self):
        rows = [{'value': v, 'group': 'A'} for v in [3, 3, 4, 8]]
        for kind in ('strip', 'raincloud'):
            with self.subTest(kind=kind):
                config = research.merge(DEFAULT, {'plot_type': kind, 'mapping': {'y': ['value'], 'group': 'group'}})
                before_rows, before_config = copy.deepcopy(rows), copy.deepcopy(config)
                first = research.compute(rows, list(rows[0]), config)
                self.assertEqual(first, research.compute(rows, list(rows[0]), config))
                self.assertEqual([p['y'] for p in first[0]], [3, 3, 4, 8])
                self.assertEqual([p['source_row'] for p in first[0]], [2, 3, 4, 5])
                self.assertEqual(len({p['x'] for p in first[0]}), 4)
                self.assertEqual(rows, before_rows)
                self.assertEqual(config, before_config)
                self.assertTrue(first[-1][-1]['measured_values_unchanged'])

    def test_raincloud_quartiles_and_degenerate_kde_guard(self):
        patch = {'plot_type': 'raincloud', 'mapping': {'y': ['v']}}
        result = self.calculate([{'v': x} for x in [1, 2, 3, 4, 9]], patch)
        method = result[-1][-1]
        self.assertEqual((method['q1'], method['median'], method['q3']), (2, 3, 4))
        self.assertEqual(method['kde_bandwidth'], 'scott')
        for values in ([3], [3, 3]):
            with self.assertRaisesRegex(ValueError, 'KDE'):
                self.calculate([{'v': x} for x in values], patch)

    def test_forest_supplied_bounds_are_exact_and_not_inferred_ci(self):
        rows = [{'label': 'A', 'estimate': 2, 'lower': 1, 'upper': 4}, {'label': 'B', 'estimate': -1, 'lower': -3, 'upper': -.5}]
        patch = {'plot_type': 'forest', 'mapping': {'x': 'label', 'y': ['estimate'], 'lower': 'lower', 'upper': 'upper'}}
        points, xlabel, ylabel, _, methods = self.calculate(rows, patch)
        self.assertEqual([p['x'] for p in points], [2, -1])
        self.assertEqual([(p['x_error_low'], p['x_error_high']) for p in points], [(1, 2), (2, .5)])
        self.assertEqual([p['y_category'] for p in points], ['A', 'B'])
        self.assertEqual((xlabel, ylabel), ('estimate', 'label'))
        self.assertIsNone(methods[-1]['confidence_level'])
        self.assertEqual(methods[-1]['n_scope'], 'displayed_estimates_not_underlying_sample_size')
        rows[0]['lower'] = 3
        with self.assertRaisesRegex(ValueError, 'lower'):
            self.calculate(rows, patch)

    def test_forest_existing_symmetric_error_and_duplicate_guard(self):
        rows = [{'label': 'A', 'estimate': 2, 'sd': .5, 'group': 'X'}, {'label': 'A', 'estimate': 3, 'sd': 0, 'group': 'Y'}]
        patch = {'plot_type': 'forest', 'mapping': {'x': 'label', 'y': ['estimate'], 'error': 'sd', 'group': 'group'}}
        points, *_, methods = self.calculate(rows, patch)
        self.assertEqual((points[0]['supplied_lower'], points[0]['supplied_upper']), (1.5, 2.5))
        self.assertEqual(points[1]['x_error_low'], 0)
        self.assertNotEqual(points[0]['y'], points[1]['y'])
        self.assertEqual(methods[-1]['interval'], 'supplied symmetric error')
        with self.assertRaisesRegex(ValueError, '多条'):
            self.calculate(rows+[rows[0]], patch)
        rows[0]['sd'] = -.5
        with self.assertRaisesRegex(ValueError, '负值'):
            self.calculate(rows, patch)

    def test_new_types_reject_ambiguous_mapping_and_computation(self):
        for patch in [
            {'plot_type': 'forest', 'mapping': {'x': 'x', 'y': ['a', 'b']}},
            {'plot_type': 'forest', 'mapping': {'y': ['a'], 'lower': 'lo'}},
            {'plot_type': 'forest', 'mapping': {'y': ['a'], 'lower': 'lo', 'upper': 'hi', 'error': 'err'}},
            {'plot_type': 'strip', 'mapping': {'y': ['a'], 'x': 'x'}},
            {'plot_type': 'ecdf', 'mapping': {'y': ['a'], 'error': 'err'}},
            {'plot_type': 'raincloud', 'analysis': {'aggregation': 'mean'}},
            {'plot_type': 'forest', 'mapping': {'y': ['a']}, 'analysis': {'fit': 'linear'}},
        ]:
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                research.merge(DEFAULT, patch)

    def test_missing_bounds_and_nonfinite_values_are_explicit(self):
        rows = [{'label': 'A', 'value': 2, 'lo': 1, 'hi': 3}, {'label': 'B', 'value': 4, 'lo': '', 'hi': 5}]
        patch = {'plot_type': 'forest', 'mapping': {'x': 'label', 'y': ['value'], 'lower': 'lo', 'upper': 'hi'}}
        points, _, _, warnings, methods = self.calculate(rows, patch)
        self.assertEqual(len(points), 1)
        self.assertTrue(warnings)
        self.assertEqual(methods[0]['omitted_rows'], [3])
        patch['analysis'] = {'missing': 'error'}
        with self.assertRaisesRegex(ValueError, '缺失'):
            self.calculate(rows, patch)
        rows[1]['lo'] = '-inf'
        with self.assertRaisesRegex(ValueError, '有限数值'):
            self.calculate(rows, patch)

    def test_capabilities_include_all_new_types(self):
        for kind in ('ecdf', 'strip', 'raincloud', 'forest'):
            self.assertIn(kind, table_io.TYPES)


class ScientificEditableExportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix='voltfigure-scientific-')
        cls.root = Path(cls.temp.name)
        cls.source = cls.root/'source.csv'
        with cls.source.open('w', newline='') as stream:
            writer = csv.DictWriter(stream, fieldnames=['category', 'value', 'group', 'error', 'lower', 'upper'])
            writer.writeheader()
            for group, values in [('A', [1, 2, 3, 4, 9]), ('B', [2, 2, 4, 5, 7])]:
                for index, value in enumerate(values):
                    writer.writerow({'category': f'Sample {index+1}', 'value': value, 'group': group, 'error': .3, 'lower': value-.2, 'upper': value+.4})
        cls.source.with_suffix('.metadata.json').write_text(json.dumps({'title': 'Deterministic unit-test fixture; not measured public data', 'kind': 'table', 'license': 'Test fixture', 'source_url': ''}))
        cls.outputs = {}
        for kind in ('ecdf', 'strip', 'raincloud', 'forest'):
            mapping = {'y': ['value'], 'group': 'group'}
            if kind == 'forest': mapping.update(x='category', lower='lower', upper='upper')
            config = research.merge(DEFAULT, {'plot_type': kind, 'mapping': mapping, 'style': {'width_mm': 118, 'height_mm': 88, 'font_pt': 9, 'legend': 'upper left'}})
            out = cls.root/kind
            result = research.render({'path': str(cls.source), 'out': str(out)}, config)
            cls.outputs[kind] = (out, result)

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def test_every_new_plot_is_vector_and_native_editable(self):
        ns = {'p': 'http://schemas.openxmlformats.org/presentationml/2006/main'}
        for kind, (out, _) in self.outputs.items():
            with self.subTest(kind=kind):
                verified(out)
                svg = ET.parse(out/'figure.svg').getroot()
                self.assertFalse(any(e.tag.endswith('}image') or e.tag.endswith('}use') for e in svg.iter()))
                self.assertTrue(any(e.tag.endswith('}text') for e in svg.iter()))
                ids = {e.attrib.get('id') for e in svg.iter()}
                self.assertIn('curve_0', ids)
                if kind == 'raincloud': self.assertIn('raincloud_0_density_0', ids)
                if kind == 'forest': self.assertIn('forest_interval_0_0', ids)
                with zipfile.ZipFile(out/'figure.pptx') as archive:
                    self.assertFalse(any(f.startswith('ppt/media/') for f in archive.namelist()))
                    slide = ET.fromstring(archive.read('ppt/slides/slide1.xml'))
                    self.assertFalse(slide.findall('.//p:pic', ns))
                    self.assertGreater(len(slide.findall('.//p:sp', ns)), 15)

    def test_all_new_types_reproduce_exact_figures_from_exported_code(self):
        for kind, (out, _) in self.outputs.items():
            with self.subTest(kind=kind):
                target = self.root/(kind+'-bundle')
                bundle(out, target, ['svg', 'png', 'pptx'])
                process = subprocess.run([sys.executable, str(target/'code/reproduce.py'), '--verify'], capture_output=True, text=True, env={**os.environ, 'MPLCONFIGDIR': str(self.root/'font-cache')})
                self.assertEqual(process.returncode, 0, process.stdout+process.stderr)

    def test_raincloud_points_can_be_restyled_highlighted_and_labeled(self):
        out, result = self.outputs['raincloud']
        config = research.merge(result['config'], {'style': {'colors': {'A': '#a42b48'}, 'series_styles': {'A': {'marker': '*', 'marker_pt': 5}}, 'point_labels': {'enabled': True, 'fields': ['y'], 'series': ['A']}, 'point_highlights': [{'series': 'A', 'point_indices': [3], 'marker': 'o', 'color': '#ff0000', 'label': 'Flagged'}], 'xlabel': 'Edited grouping'}})
        edited = self.root/'edited-raincloud'
        changed = research.render({'path': str(self.source), 'out': str(edited)}, config)
        self.assertEqual(changed['project']['plot_data_sha256'], result['project']['plot_data_sha256'])
        svg = (edited/'figure.svg').read_text()
        for required in ('Flagged', 'Edited grouping', 'point_highlight_0_0', 'point_label_0', '#a42b48'):
            self.assertIn(required, svg)


if __name__ == '__main__':
    unittest.main(verbosity=2)
