"""Generate the shared native UI dictionary from the reviewed UTF-8 table."""
from pathlib import Path
import csv,json
root=Path(__file__).parent
rows=list(csv.reader((root/'translations.tsv').read_text().splitlines(),delimiter='\t'))
languages=['zh-Hans','zh-Hant','en','ja','ko'];tables={code:{} for code in languages}
for n,row in enumerate(rows,1):
 if not row or row[0]=='zh-Hans':continue
 if len(row)!=5 or any(not value for value in row):raise ValueError(f'Incomplete locale row {n}')
 row=[x.replace('\\n','\n') for x in row]
 for code,value in zip(languages,row):tables[code][row[0]]=value
(root/'ui.json').write_text(json.dumps(tables,ensure_ascii=False,indent=2)+'\n')
print(f'{len(tables["en"])} labels × {len(languages)} languages')
