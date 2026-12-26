# 在 Windows 上核验本机转写

聊天输入框的麦克风和实验记录的录音共用同一个本地服务。点击开始才申请麦克风。用完释放设备，点放弃可丢弃当前录音。聊天只把经校对的文字放回输入框，发送时沿用原有聊天的模型设置。实验记录在用户确认后保存附件，另行启动转写。系统语音键入 Win+H 是独立入口，数据处理遵循系统设置。

## 先离线验证

在完整解压的程序根目录用 PowerShell 运行下列两条命令。用包内公开样音，无需开启麦克风或配置模型密钥。

~~~powershell
.\runtime\node\node.exe .\windows\validation\voice-cycle.cjs
.\runtime\node\node.exe .\windows\validation\audio-cycle.cjs --public-sample
~~~

1. 断网启动。输入半句草稿，点麦克风。先拒绝一次，再主动点击开始并允许录制。确认窗口关闭、Esc、取消和停止后设备指示熄灭。检查再次录音是否重新请求权限。没有权限提示时检查系统隐私设置及 WebView2。
2. 录一段带样品编号、日期、温度和单位的话，试听后用中文科研词汇模式转写。核实编辑后填入、保留已有草稿、不会自动发送。再测英文、静音、暂停使用设备和取消转写。单段上限 10 分钟。
3. 实验记录保存后添加录音。确认重启可回听，机器原文和人工修订能区分，候选条件需确认才能写入。用另一窗口修改记录，确认旧版无法覆盖新修订。M4A 保留原件，只有系统支持解码且用户同意时才添加 WAV 副本。暂不支持 CAF。
4. 若识别进程失败，记录处理器型号、系统版本和退出信息。验证 x64 CPU 兼容性、WebView2 版本和 VC++ 运行库。应用从 runtime/python、该目录内 sklearn 的 .libs 和系统目录补充 DLL 搜索路径。不要从不明网站下载单个 DLL。检查失败请先比对文件摘要。

## 工程实现与复现

windows/ui/voice.js 先尝试 AudioWorklet，无法使用时尝试 MediaRecorder，输出单声道 16 kHz PCM16。windows/speech.cjs 逐一校验语音资源，固定执行包内 x64 程序，使用标准输入传 WAV 和标准输出收文字。中文用 UTF-8 参数文件 zh-speech.rsp 传通用术语，避免 Windows 命令行代码页损坏。实验记录按附件摘要绑定结果，入口在 windows/audio.cjs 和 windows/ui/notebook-audio.js。

包内 runtime/speech 已配齐。仅在重新准备资源时需要以下五个输入，文件名按左列保存。每个输入和全部十个输出的 SHA-256 见 windows/speech-runtime.json。当前包采用发布模型的相同摘要，模型文件经公开镜像下载。

| 本地文件 | 上游 |
| --- | --- |
| engine-api.zip | [whisper.cpp v1.8.4，whisper-bin-x64.zip](https://github.com/ggml-org/whisper.cpp/releases/tag/v1.8.4) |
| weights.bin | [ggml-base-q5_1.bin](https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-base-q5_1.bin) |
| LICENSE-whisper.cpp.txt | [whisper.cpp MIT](https://github.com/ggml-org/whisper.cpp/blob/v1.8.4/LICENSE) |
| LICENSE-whisper.txt | [Whisper MIT](https://github.com/openai/whisper/blob/main/LICENSE) |
| jfk.wav | [公开英语样音](https://github.com/ggml-org/whisper.cpp/blob/v1.8.4/samples/jfk.wav) |

将上述五个文件放在开发副本的 build/speech-input 目录，在程序根目录执行 python windows/provision-speech.py build/speech-input runtime/speech。已存在的目录必须与清单一致。更新依赖时连同 windows/package.py 的固定清单摘要和样音测试一起复核。

当前仅在 Mac 上运行过同版本的 CPU 引擎，验证输入采用公开英语样音、虚拟设备和 8 段中文合成语音。科研词表在部分样本上改善了术语，但仍会误写摄氏度、编号、日期和数值。可疑单位提示仅覆盖部分写法。请逐一回听核对。没有真实 Windows 设备或中文自然语音准确率结论。
