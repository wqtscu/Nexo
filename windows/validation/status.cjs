'use strict'
// Write a handoff summary without absolute paths, captured stderr, user names or credentials.
const stages=Object.freeze({
 runtime:['本机计算运行时','核对 47 项依赖、架构、VC++ 动态库与中文目录的读写权限'],
 desktop:['窗口与密钥','检查 DPAPI、WebView2 Evergreen、菜单响应与 PDF 组件。窗口返回 8 时优先检查菜单和 PDF 工作线程。返回 10 到 17 时核对论文计算、存档和来源回跳'],
 fixed:['论文工具','按日志定位学科，核对内置工具和 CSV 摘要、归档及重启回读'],
 'desktop-cycle':['记录、图形及原件','检查中英文离线 OCR、文献关联、目录继承、数据库、联合背景与条件对照、项目 ZIP、图形版本和锁、PDF 索引与摘录回跳'],
 'attachment-cycle':['聊天附件','检查图片签名、聊天归属、分页和重启后的原件校验'],
 'math-cycle':['公式、复制和计算依据','检查 KaTeX 本地资源、化学扩展、公式和表格解析、计算依据与单次授权'],
 'project-cycle':['项目和文件夹','检查文件授权、路径过滤、归档、移动、撤权及已入库文件'],
 'figure-cycle':['绘图记忆与参考库','检查内置模板、读取记忆、外观校验、锁定、预览、版本回退和 Skill'],
 'evidence-cycle':['归档证据','确认运行凭据、历史记录指纹和来源消息一致，并核对原始导出'],
 'battery-cycle':['电池工具','检查 CV、EIS、XRD、STEM、EBSD、充放电曲线和报告原件。核对工具包依赖、标定与来源修订'],
 'research-cycle':['研究项目','核对文献集合、文件夹归属、保存版本、合成示例和项目画布的去重及重启回读'],
 'dots-cycle':['Dots 研究进展','核对离线指令、项目与问题归属、组会来源、未读动态、暂停和重启恢复。另验原生侧栏、窄窗和文件定位'],
 'connector-cycle':['Codex 本机连接','检查本机回环监听、授权范围、令牌撤销和草稿审核。另需人工确认 Windows 剪贴板'],
 'settings-cycle':['设置、用量和回收站','检查模拟用量、临时密钥、兼容文件地域、选择恢复及永久删除、工作流 MCP 子进程。另验 DPAPI 和系统确认框'],
 'assembly-cycle':['图形解读和组图','核对图表焦点、版本、编辑锁、组图排版和可编辑 PPTX 导出'],
 'richtext-cycle':['实验记录格式','核对选区、上下标、历史版本与 RTF 往返。另验中文输入法'],
 'refinement-cycle':['XRD 精修资料','核对公开谱图的文件摘要、CIF、仪器参数、缺失不确定度和任务输入。此步不执行精修'],
 'voice-cycle':['聊天本地转写','检查音频格式、取消、过期、离线识别与聊天草稿。另需实测麦克风授权'],
 'source-cycle':['条件对照原文核查','检查材料与字段归属、摘录定位、失效来源和越界拦截'],
 'library-cycle':['文献附件导入','检查合成 Zotero 和 RIS 的目录授权、附件计划、缺件和错误 PDF'],
 'audio-cycle':['实验录音','检查附件原件、转写、修订冲突和公开样音。另验 M4A 系统解码'],
 appcontainer:['AppContainer','核对隔离程序、系统策略和缓存权限，保留隔离要求'],
 'isolation-gate':['自定义计算','核对隔离程序绑定摘要、运行库索引和自检日志'],
 'method-cycle':['可复用方法','检查版本、来源、样例、发布和更换数据后的重算'],
 'market-cycle':['扩展管理','检查扩展指纹、来源预览、从工作流创建、样例图和重启回读'],
 'particle-cycle':['颗粒分析','核查合成圆盘图的检测结果、物理标定、颗粒坐标和历史输出'],
 'recorded-analysis':['录制程序回放','逐题比对提示词摘要、记录程序及参考值，提示词有变动时按接力说明重新测量，此项无在线推理']
})
const names=Object.keys(stages)
function passed(report){
 return Boolean(report.files)&&!report.error&&report.checks.length===names.length&&
  names.every(name=>report.checks.some(c=>c.name===name&&c.pass===true&&!c.skipped))
}
function summary(report){
 const first=report.checks.find(c=>!c.pass&&!c.skipped)
 const result=report.error?'校验未通过':!report.finished?'检查尚未完成':passed(report)?'全部通过':'存在失败或跳过项'
 const count=report.checks.filter(c=>c.pass).length
 const lines=['# Nexo Windows 离线验收','',
  'Nexo '+report.version+'　Windows '+report.os+'　'+report.arch+'　Node '+report.node,
  '',report.started+'　'+result+'，通过 '+count+' / '+names.length+' 项。',
  '',report.files?'已核对 '+report.files+' 个文件。清单 SHA-256 为 `'+report.manifestSHA256+'`。':'未完成文件校验。请重新核对原始 ZIP 的摘要，再解压到新的本地短路径。',
  '','| 阶段 | 状态 | 用时 | 本机日志 |','| --- | --- | --- | --- |']
 for(const name of names){
  const c=report.checks.find(row=>row.name===name)
  const label=!c?'尚未执行':c.skipped?'前置检查未通过':c.pass?'通过':c.timeout?'超时':'未通过'
  lines.push('| '+stages[name][0]+' | '+label+' | '+(c?.time_ms!=null?(c.time_ms/1000).toFixed(1)+' 秒':'—')+' | '+(c&&!c.skipped?'['+name+'.log]('+name+'.log)':'—')+' |')
 }
 lines.push('','## 交接建议','')
 if(!report.error&&first)lines.push('先复现「'+stages[first.name][0]+'」。'+stages[first.name][1]+'。')
 if(report.running)lines.push('最近启动的阶段为 '+report.running+'。若进程中断，请保留本次目录，在新的测试目录复验。')
 lines.push('请按 windows/HANDOFF.md 继续检查中文输入、系统剪贴板、缩放、原生文件选择和保存后退出。登录与在线模型均未在此运行。不要把离线回放列为新一轮模型成绩。','',
  '本摘要仅含本机版本、文件摘要和测试状态。原始日志可能包含用户目录。对外分享前请单独检查并脱敏。')
 return lines.join('\n')+'\n'
}
module.exports={stages,passed,summary}
