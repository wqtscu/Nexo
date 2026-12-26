"""Summarize the same frame and dtypes used in local numerical analysis."""
import io, base64, json
import pandas as pd

def run(inputs):
    df = pd.read_csv(io.BytesIO(base64.b64decode(inputs['data'])), low_memory=False)
    if df.empty or df.shape[1] > 100:
        raise ValueError('请选择 1 至 100 列且有观测值的表格')
    profile = {}
    for name, column in df.items():
        valid = column.dropna()
        count = valid.nunique()
        sample = valid.drop_duplicates().head(16 if count <= 16 else 3)
        if pd.api.types.is_numeric_dtype(column):
            values = json.loads(sample.to_json(orient='values', double_precision=12))
        else:
            values = [str(x)[:64] for x in sample]
        profile[str(name)[:140]] = dict(dtype=str(column.dtype), missing=int(column.isna().sum()), distinct=int(count), sample=values)
    result = dict(rows=len(df), columns=profile)
    if len(json.dumps(result, ensure_ascii=False)) > 12000:
        raise ValueError('字段摘要过长，请减少参与分析的列')
    return result
