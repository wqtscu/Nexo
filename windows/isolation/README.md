# Nexo 隔离计算辅助程序

面向 Windows 10/11 x64、.NET Framework 4.8 和 NTFS。以标准用户运行。辅助程序从应用程序目录加载随包 Python，不使用系统 Python，也不安装软件包。首次启动需在本机建立约 412 MiB 的只读运行库缓存，并允许 Windows 建立临时 AppContainer 配置文件。安全策略、组策略、文件系统或杀毒软件阻止其中任意步骤时，执行失败并返回非零退出码。禁止降级到常规 Python 执行用户代码。

## 在 Windows 交付包中验收

请在解压后的应用根目录打开 PowerShell。以下命令使用随包 Node，直接校验隔离执行器，不需要账号，也不启动界面。

~~~powershell
.\runtime\node\node.exe .\windows\isolation\smoke.cjs
if ($LASTEXITCODE) { throw "Isolation check failed" }
~~~

测试通过 --self-test 先检查新建的空白隔离样本不可读、宿主测试环境变量未继承、该次 AppContainer 的 Temp 目录可以写入和回读测试文件、算术结果为 42，pandas 中位数为 4。随后通过正式管道重复算术与中文字段中位数测试，核实不存在的软件包版本被拒绝。测试不打开个人文档，不联网。实际 Windows 验收应同时测试 Node 层的辅助程序摘要绑定及取消后进程退出。

## 通信与约束

* 不带参数时从标准输入读取 UTF-8 JSON，读至 EOF。字段为 source、inputs、requires，源代码定义 run(inputs)。仅接收精确的本地依赖版本。标准输出为单个 JSON，成功时含 ok 和 result，失败时含 ok 和 error。上限为输入和输出各 28 MiB，单步 Python 源码最大 96 KiB。`--prepare-runtime` 仅准备固定的运行库，不读取任务输入，也不启动 Python。Node 为这一步单独预留最多 8 分钟，再以原有 180 秒时限运行 `--self-test`。自检和每次实际执行前，辅助程序仍完整校验缓存。首次隔离准备和固定自检结束后，工作流继续使用 300 秒总预算中剩余的执行时间。
* 创建每任务独立的 AppContainer 配置，不请求网络或其他 capability。Windows 在创建进程时把它放入 Job，仅允许继承三条管道的子端。在恢复挂起线程前，检查 Job 归属、AppContainer 标志、SID、零 capability 与低完整性。Job 限制一个进程、1 GiB 提交内存、20 秒用户态 CPU 时间。Python 启动后另有 45 秒墙钟限制。辅助程序退出或被取消时，关闭最后一个 Job 句柄，终止其子进程。
* 运行库缓存位于 %LOCALAPPDATA%\Nexo\Isolated。仅在新建的公共解释器副本上向所有应用程序包授予读取和执行权限，以支持每次使用不同 SID。不会修改原始安装树、用户配置根目录或个人文件的权限。清单和静态 runner 内嵌于 EXE。缓存按版本分目录，校验清单散列、每个文件和重解析点，拒绝额外文件。代码和输入始终走匿名管道。请求结束后释放该次 AppContainer 配置，异常终止时下次尝试回收未使用的配置。被中断的缓存构建可能留下 build- 开头的运行库副本。
* Windows 默认允许 AppContainer 读取部分公开系统资源。运行时路径也可能包含 Windows 用户名。请避免在模型任务中加入密钥或其他敏感信息。代码生成结果仍需由调用端按业务约束验收。辅助程序限制运行资源，未提供独立磁盘配额。
* Windows 重编译可运行 .\windows\isolation\build.ps1 -OutputDirectory .\build\windows-host\bin。运行时清单应由干净的构建目录生成，manifest.py 默认只验证，--mode create 仅允许新建。重编后请重新打包，保证 Node 层绑定相应的摘要。

设计依据为 Microsoft 的 [AppContainer 启动流程](https://learn.microsoft.com/en-us/windows/win32/secauthz/implementing-an-appcontainer)、[进程创建属性列表](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-updateprocthreadattribute) 和 [Job 对象](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)。
