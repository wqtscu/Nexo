# 工业工程确认题

在仓库根目录使用 Python 3.10 以上版本和支持窗口函数的 SQLite。

```sh
python3 -B benchmarks/confirmation/industry/build.py
python3 -B benchmarks/confirmation/industry/build.py --offline
```

首次运行下载约 30 MB 公开数据，保留 `build/confirmation/industry/raw/` 可离线重建。两种模式均核对原始文件的字节数和 SHA-256。若上游变更，须使用匹配的快照。生成目录为 `build/confirmation/industry/`。以 Python 直接计算并用 SQLite 独立读回 CSV 复算，逐项核对 204 个数值。35 题累计 1,215,378 行，同源题之间共享观测。题设阈值只用于评测。

每题仅提供同名 CSV 和题面。`manifest.json` 包含评分信息，`provenance.json` 记录原始文件、许可、署名、哈希与选列、编码及单位转换。表中保留原观测，所有评测情景和转换均由本项目制作。

| 题号 | 原始资料与署名 |
| --- | --- |
| i01–04 | E. Paredes、R. Ballester-Ripoll，[SGEMM GPU kernel performance](https://doi.org/10.24432/C5MK70) |
| i05–08 | M. Akay，[Optical Interconnection Network](https://doi.org/10.24432/C5J60X) |
| i09–12 | A. Ogren、Z. Chen、L. Brinson、M. Bastawrous、C. Rudin、C. Daraio，[2D elastodynamic metamaterials](https://doi.org/10.24432/C5ZS5D) |
| i13–16 | M. Bator，[Dataset for Sensorless Drive Diagnosis](https://doi.org/10.24432/C5VP5F) |
| i17–20 | J. Gerritsma、R. Onnink、A. Versluis，[Yacht Hydrodynamics](https://doi.org/10.24432/C5XG7R) |
| i21–23 | J. Feldmesser，[Computer Hardware](https://doi.org/10.24432/C5830D) |
| i24–26 | R. Dziuba，[DZIUBA1](https://www.itl.nist.gov/div898/handbook/datasets/DZIUBA1.DAT) |
| i27–29 | C. Croarkin，[MASS](https://www.itl.nist.gov/div898/handbook/datasets/MASS.DAT) |
| i30–32 | NIST/SEMATECH，[GEAR](https://www.itl.nist.gov/div898/handbook/datasets/GEAR.DAT) |
| i33–35 | H. S. Lew，NBS，[LEW](https://www.itl.nist.gov/div898/handbook/datasets/LEW.DAT) |

前六项来自 UCI Machine Learning Repository，适用 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。后四项来自 [NIST/SEMATECH 工程统计手册](https://www.itl.nist.gov/div898/handbook/datasets.htm)，按 [NIST 公开信息说明](https://www.nist.gov/copyrights-disclaimers)及各表单独标记使用。资料提供方未参与本评测。
