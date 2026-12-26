"""Download one licensed, atomic-resolution STEM image; verify repository MD5.
Source is ZrO2, not a battery specimen. No physical pixel size is inferred.
"""
from pathlib import Path
import hashlib,json,urllib.request
ROOT=Path(__file__).resolve().parents[1];DEST=ROOT/'resources/materials15/microscopy';DEST.mkdir(parents=True,exist_ok=True)
RECORD='https://zenodo.org/api/records/5520169';FILE='ZrO2_monoclinic (1).tif'
def download(url,path):
    with urllib.request.urlopen(url,timeout=180) as response:path.write_bytes(response.read())
record=DEST/'source-record.json'
if not record.is_file():download(RECORD,record)
data=json.loads(record.read_text());assert data['metadata']['license']['id']=='cc-by-4.0'
entry=next(f for f in data['files'] if f['key']==FILE);image=DEST/'stem_zro2.tif'
expected=entry['checksum'].split(':')[1]
if not image.is_file() or hashlib.md5(image.read_bytes()).hexdigest()!=expected:download(entry['links']['self'],image)
assert hashlib.md5(image.read_bytes()).hexdigest()==expected
from PIL import Image
with Image.open(image) as im:
    assert im.size==(1024,1024) and im.mode=='I;16' and im.n_frames==1
meta={'kind':'micrograph','id':'stem-zro2-guo-2021','title':'ZrO₂ 原子分辨 STEM · Guo 2021','creator':'Yueming Guo / CNMS, ORNL','source_url':'https://zenodo.org/records/5520169','doi':'10.5281/zenodo.5520169','license':'CC BY 4.0','license_url':'https://creativecommons.org/licenses/by/4.0/','publication_date':'2021-09-22','original_filename':FILE,'file_md5':expected,'sha256':hashlib.sha256(image.read_bytes()).hexdigest(),'conditions':'原子分辨 STEM；ZrO2 monoclinic，非电池样品。源 TIFF 1024×1024 uint16；未发现物理像素标定，不从分辨率标签推测 nm/px。','calibration':{},'ground_truth':'No reference atom coordinates supplied; candidate count is not localization accuracy.','download_status':'downloaded; MD5 verified against Zenodo record; decoded grayscale TIFF'}
image.with_suffix('.metadata.json').write_text(json.dumps(meta,ensure_ascii=False,indent=2)+'\n')
print(json.dumps(meta,ensure_ascii=False))
