"""Offline, complete-case exploratory PCA. No predictive model or file access."""
import math
from numbers import Real

import numpy as np


MAX_ROWS = 20_000
MAX_FEATURES = 20


def calculate(rows: list[dict], features: list[str], units: dict) -> dict:
    """Return JSON-safe PCA coordinates in input feature and retained row order.

    Components are unit eigenvectors (PC × feature); loadings is their transpose,
    not eigenvectors multiplied by sqrt(eigenvalue). All complete rows fit the
    exploratory transform. Nothing here estimates out-of-sample performance.
    """
    if not isinstance(features, list) or not 2 <= len(features) <= MAX_FEATURES:
        raise ValueError('PCA 请明确选择 2–20 个数值特征')
    if any(not isinstance(f, str) or not f.strip() or len(f) > 300 for f in features):
        raise ValueError('PCA 特征名必须为非空文本，最多 300 字')
    if len(set(features)) != len(features):
        raise ValueError('PCA 不能重复选择同一特征')
    if not isinstance(rows, list) or not 3 <= len(rows) <= MAX_ROWS:
        raise ValueError('PCA 输入需要 3–20000 行')
    if not isinstance(units, dict) or any(
        units.get(f) is not None and not isinstance(units.get(f), str) for f in features
    ):
        raise ValueError('PCA 单位必须为文本或空值')
    values, indices = [], []
    for index, row in enumerate(rows):
        if not isinstance(row, dict):
            raise ValueError(f'PCA 第 {index + 1} 行必须为字段对象')
        parsed, missing = [], False
        for feature in features:
            value = row.get(feature)
            if value is None or (isinstance(value, str) and not value.strip()):
                missing = True
                continue
            if isinstance(value, bool) or not isinstance(value, (Real, str)):
                raise ValueError(f'PCA 第 {index + 1} 行的 {feature} 不是数值')
            try:
                number = float(value)
            except (ValueError, TypeError, OverflowError) as exc:
                raise ValueError(f'PCA 第 {index + 1} 行的 {feature} 不是有限数值') from exc
            if not math.isfinite(number):
                raise ValueError(f'PCA 第 {index + 1} 行的 {feature} 必须为有限数值')
            parsed.append(number)
        if not missing:
            values.append(parsed)
            indices.append(index)
    if len(values) < 3:
        raise ValueError('PCA 至少需要 3 行所选特征均完整的数值；不会填补缺失值')
    data = np.asarray(values, dtype=np.float64)
    for j, feature in enumerate(features):
        if np.all(data[:, j] == data[0, j]):
            raise ValueError(f'PCA 特征 {feature} 为常量，无法标准化')
        for previous in range(j):
            if np.array_equal(data[:, j], data[:, previous]):
                raise ValueError(f'PCA 特征 {feature} 与 {features[previous]} 数值完全重复')
    # Scale before centering/squaring so finite large magnitudes do not overflow.
    # Guard almost-constant columns whose variation is below reliable precision.
    magnitude = np.max(np.abs(data), axis=0)
    scaled = data / magnitude
    means_scaled = np.mean(scaled, axis=0)
    centered = scaled - means_scaled
    scales_scaled = np.sqrt(np.sum(centered * centered, axis=0) / (len(values) - 1))
    if np.any(scales_scaled <= 32 * np.finfo(np.float64).eps):
        raise ValueError('PCA 特征变化相对量级过小，数值精度不足；请检查数据')
    with np.errstate(over='ignore', under='ignore', invalid='ignore'):
        means = means_scaled * magnitude
        scales = scales_scaled * magnitude
    if not np.all(np.isfinite(scales)) or np.any(scales < np.finfo(np.float64).tiny):
        raise ValueError('PCA 特征尺度超出安全数值范围；请调整单位后重试')
    standardized = centered / scales_scaled
    try:
        _, singular_values, vectors = np.linalg.svd(standardized, full_matrices=False)
    except np.linalg.LinAlgError as exc:
        raise ValueError('PCA 数值分解未收敛；请检查特征与数据尺度') from exc
    count = min(2, len(values) - 1, len(features))
    components = vectors[:count].copy()
    for component in components:
        if component[np.argmax(np.abs(component))] < 0:
            component *= -1
    scores = standardized @ components.T
    variance = singular_values * singular_values
    ratio = variance[:count] / np.sum(variance)
    if not all(np.all(np.isfinite(a)) for a in (means, scales, components, scores, ratio)):
        raise ValueError('PCA 结果超出安全数值范围')
    return {
        'schemaVersion': 1, 'method': 'pca', 'status': 'ok',
        'features': list(features), 'units': {f: units.get(f) for f in features},
        'inputRows': len(rows), 'completeRows': len(values),
        'excludedRows': len(rows) - len(values), 'rowIndices': indices,
        'componentCount': count, 'explainedVarianceRatio': ratio.tolist(),
        'components': components.tolist(), 'loadings': components.T.tolist(),
        'scores': scores.tolist(), 'means': means.tolist(), 'scales': scales.tolist(),
        'missingPolicy': 'complete-case',
        'standardization': 'z-score (sample standard deviation, ddof=1)',
        'loadingsConvention': 'unit eigenvectors, feature by component',
        'fitScope': 'all complete input rows; exploratory only',
        'modelTrained': False, 'predictiveValidation': False,
        'limitations': [
            '仅本机无监督探索；全部完整输入行用于拟合标准化与 PCA，未做预测验证。',
            '仅空白、空值和缺少字段视为缺失并整行剔除；不填补，非数值或非有限值报错。',
            '各列按样本标准差标准化；单位仅作标注，不自动换算混合单位。',
            '行不等于独立样品；重复测量、缺失和异常值均可能影响结果。',
            '仅展示前两个主成分；方差接近或相同时方向不唯一，零方差成分无解释价值。',
            '载荷为单位特征向量；PCA 不证明因果，也不预测结果或推荐最优下一步实验。',
        ],
    }
