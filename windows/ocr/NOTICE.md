# Nexo Windows 离线 OCR 组件声明

文件版本与摘要见 [distribution.json](distribution.json)。本目录采用官方 npm 包中的 LSTM 引擎和两份语言数据。三个 tar 包的 SHA-512 与发布元数据一致，五个分发文件的 SHA-256 与对应压缩包成员一致。

## 识别引擎

[tesseract.js-core 6.1.2](https://registry.npmjs.org/tesseract.js-core/-/tesseract.js-core-6.1.2.tgz) 的作者为 antimatter15，贡献者包括 jeromewu。随包使用原版 `tesseract-core-lstm.js` 和 `tesseract-core-lstm.wasm`。Apache License 2.0 原文见 [LICENSE](LICENSE)。

This software is based in part on the work of the Independent JPEG Group.

下表对应 [构建脚本](https://github.com/naptha/tesseract.js-core/blob/3d12e9b2d4e0e9e64bd0793e2c55b2d8f6404884/build.sh) 与 [子模块清单](https://github.com/naptha/tesseract.js-core/blob/3d12e9b2d4e0e9e64bd0793e2c55b2d8f6404884/.gitmodules) 中的依赖。依赖版本采用该提交锁定的 Git 修订。LibTIFF 许可从同一修订的 GitHub 镜像取得。Emscripten 版本依据 [Docker 构建脚本](https://github.com/naptha/tesseract.js-core/blob/3d12e9b2d4e0e9e64bd0793e2c55b2d8f6404884/build-with-docker.sh) 中指定的 3.1.38。这里一并保留相关运行库声明，未逐符号重建 WebAssembly 的链接清单。

| 构建组件 | 随附文件 | 来源 |
| --- | --- | --- |
| Leptonica | [leptonica-license.txt](licenses/leptonica-license.txt) | [上游原文](https://github.com/DanBloomberg/leptonica/blob/4af068b56a9674da915debea4ed7e1b9885b17e8/leptonica-license.txt) |
| Independent JPEG Group libjpeg | [libjpeg-README.txt](licenses/libjpeg-README.txt) | [上游原文](https://github.com/LuaDist/libjpeg/blob/6c0fcb8ddee365e7abc4d332662b06900612e923/README) |
| GIFLIB | [giflib-COPYING.txt](licenses/giflib-COPYING.txt) | [上游原文](https://github.com/mirrorer/giflib/blob/fa37672085ce4b3d62c51627ab3c8cf2dda8009a/COPYING) |
| libpng | [libpng-LICENSE.txt](licenses/libpng-LICENSE.txt) | [上游原文](https://github.com/pnggroup/libpng/blob/a37d4836519517bdce6cb9d956092321eca3e73b/LICENSE) |
| LibTIFF | [libtiff-COPYRIGHT.txt](licenses/libtiff-COPYRIGHT.txt) | [上游原文](https://github.com/libsdl-org/libtiff/blob/b51bb157123264e26d34c09cc673d213aea61fc7/COPYRIGHT) |
| libwebp | [libwebp-COPYING.txt](licenses/libwebp-COPYING.txt) | [上游原文](https://github.com/webmproject/libwebp/blob/20ef03ee351d4ff03fc5ff3ec4804a879d1b9d5c/COPYING) |
| libwebp 额外专利授权 | [libwebp-PATENTS.txt](licenses/libwebp-PATENTS.txt) | [上游原文](https://github.com/webmproject/libwebp/blob/20ef03ee351d4ff03fc5ff3ec4804a879d1b9d5c/PATENTS) |
| zlib | [zlib-README.txt](licenses/zlib-README.txt) | [上游原文](https://github.com/madler/zlib/blob/21767c654d31d2dccdde4330529775c6c5fd5389/README) |
| Tesseract | [tesseract-LICENSE.txt](licenses/tesseract-LICENSE.txt) | [上游原文](https://github.com/Balearica/tesseract/blob/5a21eebeacd77dd181eec17317de7e3a20b7b9fb/LICENSE) |
| OpenLibm | [openlibm-LICENSE.md](licenses/openlibm-LICENSE.md) | [上游原文](https://github.com/JuliaMath/openlibm/blob/ae2d91698508701c83cab83714d42a1146dccf85/LICENSE.md) |
| Emscripten | [emscripten-LICENSE.txt](licenses/emscripten-LICENSE.txt) | [上游原文](https://github.com/emscripten-core/emscripten/blob/3.1.38/LICENSE) |
| LLVM libc++ | [libcxx-LICENSE.txt](licenses/libcxx-LICENSE.txt) | [上游原文](https://github.com/emscripten-core/emscripten/blob/3.1.38/system/lib/libcxx/LICENSE.TXT) |
| musl libc | [musl-COPYRIGHT.txt](licenses/musl-COPYRIGHT.txt) | [上游原文](https://github.com/emscripten-core/emscripten/blob/3.1.38/system/lib/libc/musl/COPYRIGHT) |
| LLVM libc++abi | [libcxxabi-LICENSE.txt](licenses/libcxxabi-LICENSE.txt) | [上游原文](https://github.com/emscripten-core/emscripten/blob/3.1.38/system/lib/libcxxabi/LICENSE.TXT) |
| LLVM compiler-rt | [compiler-rt-LICENSE.txt](licenses/compiler-rt-LICENSE.txt) | [上游原文](https://github.com/emscripten-core/emscripten/blob/3.1.38/system/lib/compiler-rt/LICENSE.TXT) |

## 简体中文与英文语言数据

| npm 包 | 取用的包内文件 |
| --- | --- |
| [@tesseract.js-data/chi_sim 1.0.0](https://registry.npmjs.org/@tesseract.js-data/chi_sim/-/chi_sim-1.0.0.tgz) | `4.0.0_best_int/chi_sim.traineddata.gz` |
| [@tesseract.js-data/eng 1.0.0](https://registry.npmjs.org/@tesseract.js-data/eng/-/eng-1.0.0.tgz) | `4.0.0_best_int/eng.traineddata.gz` |

两个包的 `package.json` 均声明 MIT，作者为 Balearica，贡献者包括 jeromewu。发布包没有单独的 LICENSE 或版权年份。随附 [MIT 许可说明](licenses/tessdata-packaging-MIT.txt) 按 [SPDX MIT 模板](https://github.com/spdx/license-list-data/blob/main/text/MIT.txt) 整理，作者署名取自发布元数据。

语言模型来自 [naptha/tessdata 的 4.0.0_best_int 目录](https://github.com/naptha/tessdata/tree/b86746569320a6103cea84cc2b8d9ee74f0f45d3/4.0.0_best_int)。中英文压缩文件分别与该修订中的 Git blob `7defede2087a726a0f01a8f9b3b9c092c12160cc`、`730a6a59010b9440e38dd85f9fe6b6bf0637e6eb` 完全匹配。

上游提供 [整数化与压缩脚本](https://github.com/naptha/tessdata/blob/b86746569320a6103cea84cc2b8d9ee74f0f45d3/gzip-integerize-traineddata.sh)，并在 [数据子模块](https://github.com/naptha/tessdata/tree/b86746569320a6103cea84cc2b8d9ee74f0f45d3/tesseract-ocr) 中固定 Tesseract 的 tessdata_best 数据。该训练数据采用 [Apache License 2.0](licenses/tessdata_best-LICENSE.txt)，许可取自 [tessdata_best 原始修订](https://github.com/tesseract-ocr/tessdata_best/blob/e9f15884bc503cf905c8a1dbbc9cb14458152628/LICENSE)。未从浮点模型重新运行整数化过程。Nexo 没有重新训练或改写这些模型。
