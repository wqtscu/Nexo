"""Validate user-defined notebook cards without supplying missing measurements."""
import math
import re

def validate(card):
    if not isinstance(card,dict): raise ValueError('实验卡片格式无效')
    fields=card.get('fields');values=card.get('values',{});quotes=card.get('quotes',{})
    if not isinstance(fields,list) or not 1<=len(fields)<=40 or not isinstance(values,dict) or not isinstance(quotes,dict): raise ValueError('卡片需要 1–40 个字段')
    keys=set()
    for field in fields:
        if not isinstance(field,dict): raise ValueError('卡片字段格式无效')
        key=field.get('key','')
        if not isinstance(key,str) or not re.fullmatch(r'[A-Za-z][A-Za-z0-9_]{0,59}',key) or key in keys: raise ValueError('卡片字段标识重复或无效')
        keys.add(key)
        if not isinstance(field.get('label'),str) or not 1<=len(field['label'])<=80 or field.get('type') not in ('text','number') or not isinstance(field.get('unit',''),str) or len(field.get('unit',''))>40: raise ValueError('卡片字段定义无效')
        v=values.get(key)
        if v is not None and (not isinstance(v,(int,float)) or isinstance(v,bool) or not math.isfinite(v)) and field['type']=='number': raise ValueError('卡片数字必须为有限数值')
        if v is not None and field['type']=='text' and (not isinstance(v,str) or len(v)>5000): raise ValueError('卡片文本无效')
    if set(values)-keys or set(quotes)-keys or any(not isinstance(q,str) or len(q)>10000 for q in quotes.values()): raise ValueError('卡片包含未知字段或无效原话')
