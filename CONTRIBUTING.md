# 和自己的 Codex 一起开发 Nexo

在 [任务列表](https://github.com/wqtscu/Nexo/issues) 确认要解决的问题、负责人、文件范围和验收方法。每项任务使用一条独立分支。同一任务换电脑时只交接已推送的提交。

## 第一次加入

1. 用自己的 GitHub 账号 [Fork Nexo](https://github.com/wqtscu/Nexo/fork)，保留仓库名 Nexo。用自己的 Codex 登录。准备 Git、Python 3.10+ 和 Node.js 24。
2. 将下例的 `alice` 换成自己的 GitHub 登录名。在新目录克隆自己的 Fork，核对来源和安装脚本。Windows 的 Python 命令可换成 `py -3`。

```sh
git clone https://github.com/alice/Nexo.git
cd Nexo
python3 -B scripts/team.py setup alice
python3 -B scripts/team.py start issue-42
```

`setup` 只设置这个克隆。它为 Fork 添加官方只读来源 `upstream`，向个人 `origin` 推送，在本地安装暂存区和推送检查。已有自定义钩子时停止。克隆之间不共享钩子。更新脚本后从已核对的版本再运行一次。已获写入权限的成员可直接克隆官方仓库，其他步骤不变。

`start` 从最新官方 `develop` 建立 `codex/alice/issue-42`，打印基线提交号。同一电脑并行做另一个任务可运行 `python3 -B scripts/team.py start issue-43 --worktree ../nexo-43`，在新目录另开 Codex。不要让两个会话同时编辑同一工作树。

## 交给 Codex

> 先读 README 和 AGENTS.md。只处理当前工单约定的范围，核对当前任务分支和基线。先写可复现的检查，改完运行相关测试，逐文件审查后提交并推送到我的同名分支。汇报完整 SHA、修改、验证范围、未测项目及风险。未经我授权，不在 GitHub 发消息。

首次推送使用 `git push -u origin HEAD`。换设备继续同一任务时，首次配置做到 `setup` 即可，跳过 `start`。

1. 运行 `git fetch --prune origin`。首次接手用 `git switch --track origin/codex/alice/issue-42`，已有本地分支用 `git switch codex/alice/issue-42`。
2. 两种情况都要运行 `python3 -B scripts/team.py sync`，抓取官方基线并同步个人任务分支。核对 `git rev-parse HEAD` 与交接 SHA，若不一致就保留双方提交，先协调再继续。

旧任务若缺少协作脚本或测试，保留原分支。在已完成首次配置的新版克隆中用 `start` 从最新官方 `develop` 新建任务分支，逐项迁入已审查的改动，再测试并提交 PR。

## 提交审查

从自己的任务分支向 [wqtscu/Nexo 的 develop](https://github.com/wqtscu/Nexo/compare/develop...) 发起 PR，选择自己的 Fork 作为来源。写明问题、复现、验证结果和未测平台。修改共享协议时同时检查新旧客户端。开草稿 PR 可以先讨论。

正式 PR 会核对提交和预合并结果。首次外部贡献可能需要维护者授权运行检查。新提交需要重新审查。测试通过不代表已发布。涉及权限或数据边界的改动请说明授权、迁移与回退。

只用合成或允许公开的样例。聊天、真实实验原件、同事资料、密钥、签名材料、运行时和构建包留在本机。推送前检查历史里的每一个提交，删除最新版本的敏感内容不会抹去历史。
