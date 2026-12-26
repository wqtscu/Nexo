#!/usr/bin/env python3
"""Rebuild the public scientific gallery tables from pinned, bundled sources.

No model, network, smoothing, imputation or invented observations are used.
Run: python3 scripts/research11_samples.py --check
Rebuild: python3 scripts/research11_samples.py
Source data, exact hashes, licence and transformations accompany every table.
"""
import argparse
import csv
import hashlib
import io
import json
import statistics
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'resources/research'
COMMIT = '8957207b78d6ccd1b4654a9dd9c9041b657478ab'
PENGUINS_SHA = 'f204db2c753b0937caac3cb35258562c14f073e4bbc76be24b4c51ce22767a93'
IRIS_SHA = '0fed2a99db77ec533a62dc66894d3ec6df3b58b6a8f3cf4a6b47e4086b7f97dc'
IRIS_FIELDS = ['sepal_length_cm', 'sepal_width_cm', 'petal_length_cm', 'petal_width_cm']


def sha(data):
    return hashlib.sha256(data).hexdigest()


def csv_bytes(fields, rows):
    out = io.StringIO(newline='')
    writer = csv.DictWriter(out, fieldnames=fields, lineterminator='\n')
    writer.writeheader()
    writer.writerows(rows)
    return out.getvalue().encode('utf-8')


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + '\n').encode('utf-8')


def catalogue():
    """Editable editorial recipes; measurements and method choices stay explicit."""
    blue, orange, green = '#3478A5', '#D8874B', '#37988D'
    base = {'width_mm': 118, 'height_mm': 88, 'font_pt': 9, 'font_family': 'Arial',
            'label_font_pt': 9, 'tick_font_pt': 8, 'marker_pt': 3.4, 'line_pt': 1.05,
            'spine_pt': 0.65, 'palette_colors': [blue, orange, green],
            'margins': [0.17, 0.96, 0.19, 0.94], 'marker_face': 'series',
            'legend_font_pt': 7.7, 'legend_label_spacing': 0.5, 'legend_handle_text_pad': 0.5,
            'tick_direction': 'out', 'tick_length': 3, 'tick_width': 0.65, 'tick_pad': 4,
            'label_color': '#273B43', 'tick_color': '#53616B', 'spine_color': '#53616B',
            'show_top': False, 'show_right': False, 'grid': False, 'legend': 'upper left'}
    category_names = {'relationships': '关系与趋势', 'distributions': '分布与原始点',
                      'comparisons': '比较与区间', 'matrices': '矩阵与热图'}
    recipes = []

    def add(id, title, description, category, kind, mapping, style=None, analysis=None,
            tags=None, file='iris.csv', note='', filters=None):
        patch = {'template': 'nature_compact', 'plot_type': kind, 'mapping': mapping,
                 'style': {**base, **(style or {})}}
        if analysis:
            patch['analysis'] = analysis
        if filters:
            patch['filters'] = filters
        recipes.append({'id': id, 'title': title, 'description': description,
                        'category': category, 'category_label': category_names[category],
                        'dataset_label': 'Palmer Penguins' if file.startswith('penguins') else 'UCI Iris',
                        'tags': tags or [], 'scientific_note': note, 'file': file, 'patch': patch})

    iris_shapes = {'setosa': {'marker': 'o'}, 'versicolor': {'marker': '^'}, 'virginica': {'marker': 's'}}
    add('scatter', '分组散点', '花萼与花瓣长度 · 150 个原始观测', 'relationships', 'scatter',
        {'x': 'sepal_length_cm', 'y': ['petal_length_cm'], 'group': 'species'},
        {'xlabel': 'Sepal length (cm)', 'ylabel': 'Petal length (cm)', 'series_styles': iris_shapes},
        tags=['三组对比', '原始数据'], note='每个点为一个花朵的原始测量；颜色和形状同时区分物种。')
    add('bar', '均值与误差线', '每组 50 个测量值 · mean ± SD', 'comparisons', 'bar',
        {'x': 'species', 'y': ['sepal_length_cm']},
        {'ylabel': 'Sepal length (cm)', 'xlabel': 'Species', 'legend': 'none', 'ylim': [0, 8],
         'series_styles': {'*': {'alpha': 0.85}}, 'title': 'Mean ± SD', 'title_font_pt': 9},
        {'aggregation': 'mean', 'error': 'sd'}, ['样本标准差', 'n = 50'],
        note='误差线为样本标准差 SD（ddof=1），不是标准误 SEM 或置信区间。')
    add('box', '箱线分布', '中位数、四分位数与原始离群值', 'distributions', 'box',
        {'y': ['sepal_length_cm'], 'group': 'species'},
        {'ylabel': 'Sepal length (cm)', 'xlabel': 'Species', 'legend': 'none'},
        tags=['1.5 IQR', '保留离群值'], note='须线延伸至 1.5 IQR 范围内的最远观测；不删除离群点。')
    matrix_style = {'width_mm': 118, 'height_mm': 100, 'font_pt': 8, 'label_font_pt': 8,
                    'tick_font_pt': 7.5, 'margins': [0.29, 0.94, 0.27, 0.94], 'legend': 'none',
                    'xticks': [0, 1, 2, 3], 'yticks': [0, 1, 2, 3],
                    'xtick_labels': ['Sepal\nlength', 'Sepal\nwidth', 'Petal\nlength', 'Petal\nwidth'],
                    'ytick_labels': ['Sepal length', 'Sepal width', 'Petal length', 'Petal width']}
    add('correlation', '相关矩阵', '四个形态变量 · Pearson r', 'matrices', 'correlation',
        {'y': IRIS_FIELDS}, matrix_style,
        {'color_map': 'coolwarm', 'color_range': [-1, 1], 'cell_labels': True, 'color_label': 'Pearson r'},
        ['完整行计算', '可编辑单元格'], note='全部单元格使用相同的完整样本；相关系数不代表因果关系。')
    add('line', '原始序列', '保留源文件顺序 · 不代表时间', 'relationships', 'line',
        {'x': 'sample_index', 'y': ['sepal_length_cm'], 'group': 'species'},
        {'xlabel': 'Sample index (original order)', 'ylabel': 'Sepal length (cm)',
         'line_pt': 0.85, 'legend': 'upper right', 'legend_columns': 3, 'legend_font_pt': 6.8},
        tags=['无平滑', '保留顺序'], note='横轴为源文件的行号，不是时间、实验循环或纵向跟踪同一个体。')
    add('violin', '小提琴分布', '花瓣长度的密度轮廓与中位数', 'distributions', 'violin',
        {'y': ['petal_length_cm'], 'group': 'species'},
        {'ylabel': 'Petal length (cm)', 'xlabel': 'Species', 'legend': 'none'},
        tags=['Scott 带宽', 'Gaussian KDE'], note='密度估计使用 Gaussian KDE 和 Scott 带宽；宽度不等于样本量。')
    add('histogram', '频数直方图', '共享等宽分箱 · 比较三组频数', 'distributions', 'histogram',
        {'y': ['sepal_length_cm'], 'group': 'species'},
        {'xlabel': 'Sepal length (cm)', 'ylabel': 'Count', 'legend': 'upper right',
         'series_styles': {'*': {'alpha': 0.48}}}, {'bins': 15}, ['15 个共享分箱', '原始计数'],
        note='所有物种采用同一组分箱边界；纵轴为计数，不是概率密度。')
    add('heatmap', '均值热图', '物种 × 测量变量 · 按均值聚合', 'matrices', 'heatmap',
        {'x': 'species', 'y': ['feature'], 'value': 'value_cm'},
        {'font_pt': 8, 'tick_font_pt': 7.5, 'margins': [0.29, 0.94, 0.22, 0.94],
         'legend': 'none', 'yticks': [0, 1, 2, 3], 'ytick_labels': matrix_style['ytick_labels'],
         'ylabel': '', 'xlabel': 'Species'},
        {'aggregation': 'mean', 'color_label': 'Mean length (cm)', 'color_map': 'viridis', 'cell_labels': True},
        ['真实均值', '同一量纲'], file='iris-long.csv',
        note='4 个变量都以 cm 为单位；每个单元格按同物种、同测量变量的 50 个观测取算术均值。')

    penguin_colors = {'Adelie': blue, 'Gentoo': green, 'Chinstrap': orange}
    penguin_shapes = {'Adelie': {'marker': 'o'}, 'Gentoo': {'marker': 's'}, 'Chinstrap': {'marker': '^'}}
    penguin_style = {'colors': penguin_colors, 'series_styles': penguin_shapes,
                     'xlabel': 'Flipper length (mm)', 'ylabel': 'Body mass (g)', 'marker_pt': 3.0}
    add('penguin_scatter', '形态关系', '鳍肢长度 × 体重 · 三个物种', 'relationships', 'scatter',
        {'x': 'flipper_length_mm', 'y': ['body_mass_g'], 'group': 'species'}, penguin_style,
        tags=['342 个完整观测', '双重编码'], file='penguins.csv',
        note='仅排除所选测量字段缺失的 2 条记录；不对其余字段的缺失做额外筛选。')
    fit_colors = {**penguin_colors, **{key + ' · OLS fit': value for key, value in penguin_colors.items()}}
    add('regression', '分组线性回归', '原始散点 + 各物种的 OLS 拟合', 'relationships', 'scatter',
        {'x': 'flipper_length_mm', 'y': ['body_mass_g'], 'group': 'species'},
        {**penguin_style, 'colors': fit_colors,
         'legend_styles': {key + ' · OLS fit': {'visible': False} for key in penguin_colors},
         'title': 'Within-species OLS', 'title_font_pt': 9},
        {'fit': 'linear'}, ['确定性拟合', '参数可追溯'], file='penguins.csv',
        note='各物种独立进行无权重普通最小二乘拟合；不计算置信带或 p 值；原始点不被替换。')
    distribution_style = {'colors': penguin_colors, 'ylabel': 'Body mass (g)', 'xlabel': 'Species',
                          'legend': 'none', 'marker_pt': 2.5}
    add('strip', '原始观测点', '每个点都保留 · 确定性横向错位', 'distributions', 'strip',
        {'y': ['body_mass_g'], 'group': 'species'}, distribution_style,
        tags=['342 个原始点', '无聚合'], file='penguins.csv',
        note='仅横向错位减少重叠，体重数值保持不变；点的位置可确定性复现。')
    add('raincloud', '雨云分布', '半小提琴 + 箱线 + 全部原始点', 'distributions', 'raincloud',
        {'y': ['body_mass_g'], 'group': 'species'}, distribution_style,
        tags=['原始点与分布', '中位数'], file='penguins.csv',
        note='密度、箱线和原始点使用相同的完整样本；KDE 仅辅助展示分布，不产生新观测。')
    add('ecdf', '经验累积分布', '无需分箱 · 逐级展示观测比例', 'distributions', 'ecdf',
        {'y': ['body_mass_g'], 'group': 'species'},
        {'colors': penguin_colors, 'xlabel': 'Body mass (g)', 'ylabel': 'Cumulative fraction',
         'legend': 'lower right', 'ylim': [0, 1.04], 'line_pt': 1.4, 'marker': 'none'},
        tags=['无分箱', '精确阶梯'], file='penguins.csv',
        note='F(x) = 该组中数值不大于 x 的观测数 / 该组有效观测总数；无平滑、无分箱。')
    add('forest', '均值与离散范围', '横向区间 · mean ± sample SD', 'comparisons', 'forest',
        {'x': 'species', 'y': ['mean_body_mass_g'], 'error': 'sd_body_mass_g'},
        {'xlabel': 'Body mass (g)', 'ylabel': '', 'legend': 'none', 'marker_pt': 6,
         'margins': [0.29, 0.96, 0.19, 0.9], 'title': 'Mean ± SD (not a confidence interval)',
         'title_font_pt': 8, 'yticks': [0, 1, 2],
         'ytick_labels': ['Adelie (n=151)', 'Chinstrap (n=68)', 'Gentoo (n=123)']},
        tags=['明确提供区间', '样本标准差'], file='penguins-summary.csv',
        note='输入为源测量的按物种汇总表，误差明确为样本 SD（ddof=1）；这不是置信区间或元分析。')
    add('penguin_histogram', '体重频数分布', '共享分箱 · 展示物种间分布重叠', 'distributions', 'histogram',
        {'y': ['body_mass_g'], 'group': 'species'},
        {'colors': penguin_colors, 'xlabel': 'Body mass (g)', 'ylabel': 'Count', 'legend': 'upper right',
         'series_styles': {'*': {'alpha': 0.45}}}, {'bins': 18},
        ['18 个共享分箱', '342 个有效值'], file='penguins.csv',
        note='所有物种使用同一组等宽分箱；有效样本量不同，纵轴为计数，不作密度归一化。')
    add('penguin_violin', '岛屿分布比较', '鳍肢长度 · 按采集岛屿分组', 'distributions', 'violin',
        {'y': ['flipper_length_mm'], 'group': 'island'},
        {'xlabel': 'Island', 'ylabel': 'Flipper length (mm)', 'legend': 'none'},
        tags=['3 个岛屿', '观察性比较'], file='penguins.csv',
        note='不同岛屿的物种构成不同；展示观察分布，不能将差异解释为岛屿的因果效应。')
    add('penguin_correlation', '形态相关结构', '四个测量变量 · 标注 Pearson r', 'matrices', 'correlation',
        {'y': ['bill_length_mm', 'bill_depth_mm', 'flipper_length_mm', 'body_mass_g']},
        {**matrix_style, 'xtick_labels': ['Bill\nlength', 'Bill\ndepth', 'Flipper\nlength', 'Body\nmass'],
         'ytick_labels': ['Bill length', 'Bill depth', 'Flipper length', 'Body mass']},
        {'color_map': 'coolwarm', 'color_range': [-1, 1], 'cell_labels': True, 'color_label': 'Pearson r'},
        ['342 个完整观测', '相关非因果'], file='penguins.csv',
        note='4 个变量共同完整的 342 个样本；混合物种的相关性不等于每个物种内部的相关性。')
    add('penguin_box', '子集箱线比较', 'Gentoo 子集 · 按性别比较体重', 'comparisons', 'box',
        {'y': ['body_mass_g'], 'group': 'sex'},
        {'xlabel': 'Sex (Gentoo subset)', 'ylabel': 'Body mass (g)', 'legend': 'none',
         'palette_colors': [green, blue], 'width_mm': 118},
        tags=['显式筛选', '1.5 IQR'], file='penguins.csv',
        filters=[{'column': 'species', 'op': 'eq', 'value': 'Gentoo'}],
        note='先明确筛选 Gentoo，再按完整的性别与体重字段绘图；未进行显著性检验或添加星号。')
    assert len(recipes) == 18
    return recipes


def build():
    original = (DATA / 'source/penguins-original.csv').read_bytes()
    iris_source = (DATA / 'source/bezdekIris.data').read_bytes()
    assert sha(original) == PENGUINS_SHA, 'Penguins source hash changed'
    assert sha(iris_source) == IRIS_SHA, 'Iris source hash changed'
    penguins = list(csv.DictReader(io.StringIO(original.decode('utf-8'))))
    assert len(penguins) == 344
    fields = list(penguins[0])
    # Missing entries stay missing. The original literal NA is retained in source.
    normalized = [{k: '' if value == 'NA' else value for k, value in row.items()} for row in penguins]
    summary = []
    for species in sorted({row['species'] for row in normalized}):
        selected = [row for row in normalized if row['species'] == species]
        values = [float(row['body_mass_g']) for row in selected if row['body_mass_g']]
        summary.append({'species': species, 'n': len(values),
                        'mean_body_mass_g': format(statistics.mean(values), '.17g'),
                        'sd_body_mass_g': format(statistics.stdev(values), '.17g')})
    outputs = {'penguins.csv': csv_bytes(fields, normalized),
               'penguins-summary.csv': csv_bytes(['species', 'n', 'mean_body_mass_g', 'sd_body_mass_g'], summary)}
    shared = {
        'kind': 'table', 'source_url': 'https://allisonhorst.github.io/palmerpenguins/',
        'documentation_url': 'https://allisonhorst.github.io/palmerpenguins/reference/penguins.html',
        'doi': '10.5281/zenodo.3960218', 'paper_doi': '10.1371/journal.pone.0090081',
        'creator': 'Kristen B. Gorman and Palmer Station Antarctica LTER; package by Allison M. Horst, Alison P. Hill and Kristen B. Gorman',
        'license': 'CC0 1.0 Universal — https://creativecommons.org/publicdomain/zero/1.0/',
        'license_source_url': 'https://allisonhorst.github.io/palmerpenguins/LICENSE.html',
        'source_file': 'inst/extdata/penguins.csv', 'source_commit': COMMIT,
        'download_url': 'https://raw.githubusercontent.com/allisonhorst/palmerpenguins/' + COMMIT + '/inst/extdata/penguins.csv',
        'download_sha256': PENGUINS_SHA, 'source_file_sha256': PENGUINS_SHA,
        'downloaded_at': '2026-10-17', 'normalization_script': 'scripts/research11_samples.py',
        'conditions': '344 adult foraging penguins; 3 species, 3 islands in Palmer Archipelago, Antarctica; study years 2007–2009. Observational data, not a controlled intervention.',
        'units': {'bill_length_mm': 'mm', 'bill_depth_mm': 'mm', 'flipper_length_mm': 'mm', 'body_mass_g': 'g'},
        'warnings': ['Missing measurements are preserved; calculations use only explicitly selected complete fields and report omitted rows.', 'Study year is a collection year, not elapsed time or a longitudinal identifier.'],
    }
    outputs['penguins.metadata.json'] = json_bytes({**shared, 'id': 'palmer_penguins_344',
        'title': 'Palmer Penguins · 南极企鹅形态测量', 'rows': len(normalized),
        'species_counts': dict(Counter(row['species'] for row in normalized)),
        'missing_counts': {field: sum(not row[field] for row in normalized) for field in fields},
        'data_sha256': sha(outputs['penguins.csv']),
        'transformations': ['Replace source NA tokens with empty CSV fields; retain all 344 records, original row order, original headers and all non-missing values unchanged.']})
    outputs['penguins-summary.metadata.json'] = json_bytes({**shared, 'id': 'palmer_penguins_body_mass_summary',
        'title': 'Palmer Penguins · 体重均值与样本标准差', 'rows': len(summary),
        'derived': True, 'data_sha256': sha(outputs['penguins-summary.csv']),
        'units': {'mean_body_mass_g': 'g', 'sd_body_mass_g': 'g', 'n': 'observations'},
        'source_table': 'penguins.csv', 'source_table_sha256': sha(outputs['penguins.csv']),
        'statistics': {'estimate': 'arithmetic mean', 'interval': 'mean ± sample standard deviation (SD, ddof=1); NOT a confidence interval',
                       'missing': 'Exclude only records with missing body_mass_g within each species; 342 measurements used from 344 source records',
                       'n_by_species': {row['species']: row['n'] for row in summary}},
        'transformations': ['Normalize the pinned source as penguins.csv, group by species, omit missing body_mass_g, compute statistics.mean and statistics.stdev (sample SD with denominator n−1).',
                            'Sort species alphabetically and write n, mean and sample SD at 17 significant digits. No confidence interval, effect size, p-value, weighting or causal interpretation computed.']})
    # Rebuild the existing Iris normalization exactly in numerical content.
    iris_rows = []
    for index, row in enumerate(csv.reader(io.StringIO(iris_source.decode('utf-8'))), 1):
        if not row:
            continue
        iris_rows.append({'sample_index': index, **dict(zip(IRIS_FIELDS, row[:4])), 'species': row[4].removeprefix('Iris-')})
    assert len(iris_rows) == 150
    outputs['iris.csv'] = csv_bytes(['sample_index', *IRIS_FIELDS, 'species'], iris_rows)
    outputs['iris-long.csv'] = csv_bytes(['sample_index', 'species', 'feature', 'value_cm'], [
        {'sample_index': row['sample_index'], 'species': row['species'], 'feature': field, 'value_cm': row[field]}
        for row in iris_rows for field in IRIS_FIELDS])
    for name in ('iris', 'iris-long'):
        meta = json.loads((DATA / (name + '.metadata.json')).read_text())
        meta.update({'normalization_script': 'scripts/research11_samples.py', 'data_sha256': sha(outputs[name + '.csv'])})
        outputs[name + '.metadata.json'] = json_bytes(meta)
    outputs['presets.json'] = json_bytes(catalogue())
    return outputs


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='Check exact reproducibility without modifying files')
    args = parser.parse_args()
    outputs = build()
    for name, data in outputs.items():
        path = DATA / name
        if args.check:
            assert path.is_file() and path.read_bytes() == data, 'Reproduction mismatch: ' + name
        else:
            path.write_bytes(data)
        print(('Verified' if args.check else 'Wrote'), name, sha(data))


if __name__ == '__main__':
    main()
