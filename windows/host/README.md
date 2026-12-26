# Nexo Windows 桌面宿主

目标环境为 Windows x64、.NET Framework 4.8、[Microsoft Edge WebView2 Evergreen 运行时](https://developer.microsoft.com/microsoft-edge/webview2/)。请在可信的本地安装目录中运行解压后的完整程序。无需管理员权限。发布前应在真实 Windows 上完成下方验收，并按分发渠道签名。

## 从源码构建

在项目根目录执行 Windows PowerShell 命令。默认生成目录是项目的 build\windows-host\bin。

~~~powershell
.\windows\host\build.ps1 -Test
~~~

可用 -OutputDirectory 设置空的发布目录。可选 -SdkPackage 指向 Microsoft.Web.WebView2.1.0.4370.26.nupkg，省去在线获取 SDK。脚本检查 SHA-256，调用系统 .NET Framework x64 编译器。-Test 仅运行策略检查，不启动界面。

发布时将上述 bin 的全部内容放到应用根目录，保留 WebView2-LICENSE.txt 和 WebView2-NOTICE.txt。包内还应包含 windows\ui、windows\server.cjs、windows\methods.json、shared、app、resources\agent-catalog 和 runtime\node\node.exe 等项目依赖。请勿把开发用的 SDK、编译器或测试密钥打入安装包。

## 本地运行

- WebView2 以 https://nexo.local/index.html 打开映射的 windows\ui 文件夹。拒绝外部框架、导航、浏览器下载和常规权限请求。麦克风仅限可信本地页面的用户操作，逐次询问并禁止保存权限。冒烟测试关闭录音权限。界面脚本由本地文件加载，请在 HTML 中使用限制网络和内嵌脚本的 CSP。
- 宿主优先启动随包的 Node，再从 PATH 中查找绝对路径。Windows 入口和共享核心通过 UTF-8 JSON Lines 通信。关窗关闭标准输入，等待核心退出，最后关闭 Windows Job Object 以回收子进程。
- 每个 Windows 用户在 %LOCALAPPDATA%\Nexo 下拥有自己的 native-data、workflow-data、credentials 和 WebView2 目录。Python 优先使用 VOLTF_PYTHON 绝对路径，默认使用安装包根目录的 runtime\python\python.exe。
- chrome.webview.postMessage 发送 {id,method,params}，message 事件返回 {id,result}、{id,error} 或 {event,data}。id 必须是唯一的非空字符串。保留 __host_key__: 前缀用于内部通信。业务方法必须声明在 windows\methods.json。
- host.pickFiles 接受 extensions、multiple、title。取消时返回空数组。host.pickFolder 和 host.save 取消时返回空字符串。host.save 需要 name 和 base64，先确认另存为路径。host.openExternal 需人工确认完整 HTTPS 地址。
- host.apiKey 的 provider 可选 deepseek、openai、anthropic、qwen、kimi。key 为空串时删除，省略时查询，返回字段仅有 provider 和 configured。宿主通过 Windows 当前用户 DPAPI 加密，启动时先恢复至核心。请勿将密钥写入网页持久化存储、日志或普通业务 RPC。
- 核心内部的 credentialsKeychainLoad 使用私有 id，参数为 {provider,apiKey,supersedesTemporary:true}，成功时不返回密钥。宿主处理 {event:"host",requestId,method,args}，通过无 id 的 host.reply 发送 {requestId,result}。Windows 端不支持 macOS 商店安全书签。

- `host.pickFiles` 使用 `purpose=notebookAttach` 标识现场材料。宿主按原样记录本次选中的文件名，每个路径仅允许一次 `notebookAttach`。再次选择或取消会替换之前的选择。Node 核对项目、记录、修订、文件类型、大小及归档副本。不同来源的文件选择不共用此权限。

- 电池工具的选择器使用 `purpose=notebookBattery`，一次最多选择 12 个文件。可以为已选择文件调整参数重算。调用 `host.releaseBattery`、取消选择、选择其他文件或退出面板会使本次选择失效。项目目录预览走项目授权，不共用这项临时权限。

## Windows 设备验收

1. 使用含中文和空格的解压路径，启动 Nexo，检查中文界面、缩放和本地数据位置。
2. 导入文件和文件夹，分别测试选择、取消、多选。跑一个科研场景并导出，核实文件内容及取消后未写入。
3. 在隔离测试账号配置临时测试密钥，核对保存、重启恢复、清除及页面仅显示状态。关闭后检查 Node 和 Python 子进程退出。
4. 取消外部链接确认，核实浏览器未打开。尝试非 HTTPS 链接，确认被拒绝。验证缺少运行时时会显示帮助入口。

## 隔离启动和 DPAPI 验收

在已解压的 Windows 包根目录运行以下命令。脚本仅使用随包的 Node、固定测试字节和新建测试目录。

~~~powershell
.\runtime\node\node.exe .\windows\host\smoke.cjs
if ($LASTEXITCODE) { throw "Host QA failed" }
~~~

也可单独运行界面检查。

~~~powershell
(Start-Process .\Nexo.exe -ArgumentList '--ui-smoke' -Wait -PassThru).ExitCode
~~~

测试模式每次在 %LOCALAPPDATA%\Nexo\qa 下新建独立随机目录。WebView2 用户目录、核心设置、工作流和临时文件仅使用本次测试路径。跳过密钥恢复，--ui-smoke 界面仅允许 bootstrap 请求。检查离线设置、空会话列表、消息输入框、侧栏新聊天及设置按钮。随后由 WinForms 菜单触发搜索，使用本机生成的 PDF 检查 WebView2 工作线程和像素结果。成功后窗口自动关闭，返回 0。参数无效返回 2，目录问题返回 3，初始化异常返回 4，提前关窗返回 5，45 秒超时返回 6，界面或核心故障返回 7，原生菜单触发搜索或 PDF 渲染自检失败返回 8。关闭后仅清理本次临时目录。WebView2 文件被占用时可能保留部分测试缓存。

桌面验收还会用 --study-smoke 再开一次独立窗口。在空白离线配置下，按固定顺序进入天文学应用，运行随包的 Pantheon+ 第一题。结果须为 17 条。接着保存至新记录，打开成果，核对 17 条，再跳转到同一条原消息。界面仅能请求 bootstrap 和 Policy.StudyMethod 指明的本机论文运行与记录方法。禁止访问系统选择框、账户、模型、任意代码和外部路径。不会读取正式会话。

单独复查可在包根目录执行以下命令。

~~~powershell
(Start-Process .\Nexo.exe -ArgumentList '--study-smoke' -Wait -PassThru).ExitCode
~~~

成功返回 0。整个窗口限时 150 秒。9 表示启动前提不满足，10 至 17 依次对应首页、天文工具、运行参数、结果与保存入口、保存确认、成果链接、归档数值与来源入口、精确消息回跳。若失败，保留 desktop.log，在临时验收副本复现，不要用联网登录或更换数据规避问题。

Nexo.Account.exe 单独编译。它只接受 protect 或 unprotect 参数，标准输入与输出使用原始二进制，输入读至 EOF。两端均要求非空且不超过 4 MiB。DPAPI 加密有额外开销，密文超过限制时失败。使用当前 Windows 用户和固定的账户用途熵。错误时返回非零，不打印异常内容。调用方须仅通过管道接收结果，禁止记录明文字节。测试使用 256 个合成字节，不读取个人账户。

~~~powershell
.\windows\host\build-account.ps1 -Test
~~~

桌面宿主的 build.ps1 仅编译显式列出的六个源文件。账户工具使用独立入口。隔离计算的构建和测试见 windows\isolation\README.md。完整发布包需同时包含 Nexo.exe、Nexo.Account.exe、Nexo.Isolate.exe，以及相应依赖。

## 窗口与退出

DesktopCommands.cs 使用 WinForms MenuStrip 传递固定的 desktop:command 消息，网页端和菜单共用同一张命令表。窗口预设仅接受 compact、standard、wide。窗口尺寸按屏幕工作区限定。普通模式允许从系统拖入图片，应用内阻止外部导航，文件内容仅由聊天输入区接收。测试模式禁止外部拖放。

用户关窗时先查询工作区的保存状态。未保存记录、保存中、执行中、编辑中和未发草稿分别处理。页面无响应时显示风险确认，默认不退出。强制结束进程无法保证保存。请在目标设备单独测试 IME、剪贴板、拖放和关窗。

## 本机连接与扩展选择

宿主拒绝所有以 `__host_` 开头的网页请求 ID。复制本机 MCP 连接时，只有在原生确认后才用私有 ID 向 Node 索取当前配置。检查本机地址、临时凭据格式和审批模式后再写入剪贴板，页面只收到布尔值。使用 [Microsoft 的剪贴板标记](https://learn.microsoft.com/en-us/windows/win32/dataxchg/clipboard-formats#cloud-clipboard-and-clipboard-history-formats) 请求排除系统历史与云同步。第三方剪贴板仍可能访问。请在实机验证拒绝、过期、成功与退出路径，不得记录凭据。

文件选择器对 marketInspectFile 只保留一个 .nexoagent 路径，供一次检查和一次安装。新的文件选择会清除旧授权。Node 再读扩展并比对被确认的引用。跨平台编译时执行了 117 项宿主策略检查，系统对话框、DPAPI 和 WebView2 仍需原生验证。

## 设置的原生边界

host.apiKey 的 mode 为 temporary 时，只允许有效的非空值，由宿主以私有请求号调用 credentialsSave。restore 模式不接受 key，重新载入当前用户 DPAPI 值或清除临时覆盖。save 为默认模式。普通 UI 无权直接调用这两个私有密钥处理器。兼容文件含同一服务商的值时，界面只提供临时覆盖。

host.openStorage 固定打开本用户的默认 native-data 目录，拒绝重解析点。host.notices 只读取随包第三方声明。purgeTrash 和 usageReset 均要求系统弹窗二次确认，默认为否。前者限定一次 1 至 1000 条唯一标识。核心复核仍在回收站的记录和文件引用。后者校验请求次数与最近记录时间，过期时须刷新。
