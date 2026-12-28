# Aeconn 换机恢复手册

使用 Node.js 24.x、npm、Git 和可写的持久磁盘。以下命令在 PowerShell 中执行。网页、API、语音 WebSocket 和后台任务由同一个 Node 进程提供。只运行一个实例。

## 先选要恢复的内容

| 目标 | 需要保存的内容 |
| --- | --- |
| 运行模拟版 | 公开仓库、锁文件、字体、示例资料和配置模板均在 Git 中。安装依赖需要访问 npm 或完整的本地包缓存。 |
| 恢复已有工作 | 使用独立保存的 SQLite 一致性备份，包含账号、案例、对话、事实、数据库内的资料与批准版本、报告与 PDF、费用账本和审核记录。 |
| 再次连接真实服务 | 重新配置 API 凭据和 Google 只读授权。旧 Windows 登录令牌不能直接移植。 |
| 继续研究和处理大视频 | 另存未完成上传的原件、独立研究目录、阅读断点、版本索引与费用账本。不要将旧运行锁或临时进程状态复制到新实例。 |

## 1. 旧机器仍可用时

在项目根目录确认实际使用的 `DATABASE_PATH`。完成在途录音和视频导入，使用下列命令创建新的快照。把示例盘符替换为自己控制的加密移动盘或受限存储。每次使用不同文件名。

```powershell
git rev-parse HEAD
npm run backup -- "X:\Aeconn\snapshot-01.sqlite"
Get-FileHash -Algorithm SHA256 "X:\Aeconn\snapshot-01.sqlite"
```

将提交号和哈希与备份一起保管，至少一份放在电脑以外。保留上一次已验证的快照。运行中的 SQLite 可能还有内容在 WAL 中，使用上述在线备份命令。不要把业务数据、主机配置、研究副本或凭据放进公开 GitHub 仓库。已暂存的录音、登录会话和历史资料可能包含个人信息。保护好备份和解密凭据。

## 2. 在新机器重建

```powershell
git clone --branch main https://github.com/ovo0809/AconGlobalBot.git
Set-Location AconGlobalBot
git rev-parse HEAD
npm ci
if (Test-Path -LiteralPath .env.local) { throw "已有本机配置，停止复制模板。" }
Copy-Item -LiteralPath .env.example -Destination .env.local -ErrorAction Stop
```

只在全新目录里复制模板。如需严格复现旧版本，在安装依赖前用 `git switch --detach <备份对应的提交号>`。在本机编辑新建的 `.env.local`，首次启动前检查下列设置。若系统环境里已有同名变量，也要核对，因为进程环境可优先于本地文件。

```dotenv
HOST=127.0.0.1
PORT=3000
LLM_PROVIDER=mock
VOICE_PROVIDER=mock
RECORDING_PROVIDER=mock
KNOWLEDGE_REMOTE=off
GOOGLE_DRIVE_ENABLED=off
MAIL_MODE=dry_run
REVIEW_MAIL_MODE=dry_run
ALLOW_NETWORK_DEMO=false
AI_CASE_BUDGET_USD=8
AI_DAILY_BUDGET_USD=40
AI_MONTHLY_BUDGET_USD=160
```

**恢复原案例时先完成下列步骤，再启动服务。** 在新电脑核对快照 SHA-256，目标必须尚不存在。

```powershell
Get-FileHash -Algorithm SHA256 "X:\Aeconn\snapshot-01.sqlite"
npm run restore -- "X:\Aeconn\snapshot-01.sqlite" "./data/recovered.sqlite"
```

检查返回结果，在 `.env.local` 中设置 `DATABASE_PATH=./data/recovered.sqlite`。保留快照原件。版本不匹配时先核对备份对应的提交，禁止手工改写版本号。旧库的账号沿用备份中的密码哈希，修改模板不会重置这些账号。不要迁移 `.runtime.sqlite`。首次启动会恢复队列，先在隔离副本验证，避免在两台主机同时处理同一批任务。

**只需空白模拟版时**，使用模板里的默认数据库路径。没有业务快照时会初始化合成案例。模板的示例密码仅供本机演示。

## 3. 构建并核对

当前锁定的 Next.js 16.4.3 在本机首次构建时报告安全警告并退出。仅在本机隔离验证时按工具提示重试相同构建命令。对外部署前应先评估安全更新并重新测试。

```powershell
npm run build
npm start
```

打开 [本机工作区](http://127.0.0.1:3000)。检查登录、案例归属、历史报告版本、PDF 下载、复核队列、资料权限与用量账本。先用合成案例验证访谈与报告，核对没有真实邮件或模型调用。若只看到示例数据，先停服务核对工作目录和数据库路径，不要覆盖原快照。

核对完成后按需单独配置 [Google Drive 只读授权](google-drive.md) 与 [云端服务](providers.md)。恢复前需准备公司账号的登录与找回方式。真实服务、审批邮件及外网共享均需独立开启。更多说明见 [运维与迁移](operations.md)。
