# Nexo Windows x64 科研运行时

项目根的 `runtime/python/python.exe` 来自 [CPython 3.12.10 官方嵌入式包](https://www.python.org/downloads/release/python-31210/)。此版本是 3.12 系列最后一个提供常规官方 Windows 安装包的维护版本。后续 3.12 安全更新需另行评估，公开发布前请复核解释器和全部依赖的安全补丁。当前包供开发验证使用。

## 离线重建

在 Nexo 项目根目录使用独立的 Python 3.11 或更高版本构建。首次获取依赖需 curl，构建器只读取经过校验的 ZIP 和 wheel，不安装或执行其中的代码。

```sh
python3 windows/python/build.py --cache build/win-python/cache --output build/win-python/runtime/python
python3 windows/python/build.py --offline --cache build/win-python/cache --output build/win-python-replay/runtime/python
```

输出目录须为新路径。将其内容作为完整的 `runtime/python` 放在与 `backend` 并列的 `runtime` 下。保留 `python312._pth` 中的标准库、解释器目录、随包依赖和相对路径 `../../backend`。不加载用户站点和第三方启动脚本。运行时显式使用 `-X utf8`，不要依赖系统代码页。

`runtime-lock.json` 固定官方嵌入包及 47 个适用于 CPython 3.12 x64 的 PyPI 二进制发行文件。包含 `requirements-verified.txt` 的全部 46 个包和 Windows 的 tzdata。运行时内保留 CPython 的 LICENSE、依赖原始 dist-info 授权和 `runtime-notices.json` 索引。另附 [Apache 2.0 官方许可](https://www.apache.org/licenses/LICENSE-2.0.txt) 供 FlatBuffers 和 SentencePiece 查阅。生成阶段跳过 setuptools 的六个跨架构启动器模板。不要从导入的扩展包重新生成 `app/runtime/windows-operators.json`。

## 真机验收

在开发包根目录打开 PowerShell。重新解压到较短的新路径，避免误用旧依赖。

```powershell
.\runtime\python\python.exe -I -X utf8 -B .\windows\python\smoke.py --scratch "$env:LOCALAPPDATA\Nexo\qa"
```

脚本验证 47 个版本，在独立进程中导入主要扩展，并用含中文和空格的 CSV 路径调用产品 worker。若提示缺少 MSVCP140.dll、MSVCP140_1.dll，或 ONNX Runtime 导入失败，先检查 [微软官方 Visual C++ v14 x64 运行库](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist)。可在联网电脑上获取[官方安装程序](https://aka.ms/vc14/vc_redist.x64.exe)，验证 Microsoft 数字签名后在目标电脑安装。永久链接指向的版本会更新，此次离线核查取得的文件 SHA-256 为 `7aca0477c32519e54d888102ecf02495c8c05f83d61858a73bf75958ddc29835`。该安装程序单独获取，未随开发包转发。

## 开发包验包

将 ZIP 及同名 `.zip.sha256` 一起保留，用独立开发环境执行以下命令。校验和只能发现内容变化，不能代替可信来源或代码签名。完整验包会逐文件读取 ZIP 内的 SHA256SUMS，复核 Node.js、Python 依赖、15 个扩展的计算节点及 11 组 CSV 的指纹。

```sh
python3 windows/package.py --verify Nexo-Windows-x64.zip
```

## Windows 隔离计算自检

在完整解压的 Windows x64 开发包根目录运行以下命令。原有 18 个审核节点仍使用固定随包源码。其余工作流及对话中的计算只通过应用根目录的 `Nexo.Isolate.exe` 运行。

```powershell
.\runtime\node\node.exe .\windows\isolation-smoke.cjs
.\runtime\node\node.exe .\windows\smoke.cjs
```

第一条检查随包程序摘要、AppContainer 隔离、算术和 pandas，随后运行一个带中文输入的非固定计算节点并检查启动前取消。首次准备隔离环境允许最多 180 秒，后续一次计算允许 65 秒。第二条在新建的独立工作区核对公开数据、导出和重启后重读，可独立验证固定工具。

`windows/package.py` 仅从构建目录的 `win-host/bin/Nexo.Isolate.exe` 读取发布程序，打包时将它的 SHA-256 绑定到归档内的 Node 模块。源代码目录没有绑定摘要。缺少文件、摘要变化或隔离自检失败时，动态计算会停止。请核对完整包、系统权限和自检提示，使用原始发布包重新验收。不要手工替换程序或摘要。隔离自检结果仅在当前 Node 进程内缓存，重启后重新检查。

本机复核时还应在计算运行中点停止，确认该任务的辅助进程和 Python 子进程均已退出，其他任务可继续运行。开发包的摘要校验不代替发布者签名，发布前需在目标 Windows 版本上实测这些行为。
