# Aeconn AI Agent · 顾问访谈 Demo

**[换电脑或硬盘故障后的恢复步骤](docs/redeploy.md)**　从 GitHub 可重建模拟版。恢复原有案例、报告、已复核资料与用量账本还需单独保管的数据库备份。

## 2026-12-22 · 发给 Charles 审批

顾问打开内部报告，点击「发给 Charles 审批」。Charles 从「等我批准」或邮件中的「查看并审批」进入，核对附件版本后批准，或写明需要补充的事项并退回。顾问回到原报告查看结果。演示模式只登记待办和邮件预览。普通报告分发仍走独立的「通知预览」。

正式环境仅在部署端显式启用 `REVIEW_MAIL_MODE=resend`。设置 `REVIEW_APP_ORIGIN` 为能登录同一系统的公网 HTTPS 根地址，`CHARLES_REVIEW_EMAIL` 必须和管理员已核验的公司邮箱一致。通过服务端密钥管理提供 `MAIL_RESEND_API_KEY` 和已获发信授权的 `MAIL_FROM`。先验证收件箱管理权、发件域及登录权限，再用合成报告检查单一收件人、附件一致性、旧链接只读和回执。不要让真实客户资料进入测试。详见[运行与验收说明](docs/verification.md)。


## 2026-12-22 · 安宁的长期护理问答

本地模拟访谈可以在同一轮保存客户陈述、回应照护费用问题，再按需只补问一个缺口。已复核、范围匹配且版本有效的资料可补充询价项。没有依据时给通用框架，具体条款或价格交顾问核对。查看[访谈规则](docs/interview-design.md)、[复测方法](docs/verification.md)与[复核入口](docs/google-drive.md)。

## 2026-12-18 · 可复核的模拟访谈

[完整访谈截图](docs/examples/ltc-20261218/conversation.png) · [客户画像截图](docs/examples/ltc-20261218/report.png) · [三页合成 PDF](docs/examples/ltc-20261218/ltc-synthetic.pdf) · [复现步骤与验收边界](docs/verification.md)

同一条回答中的目标、开始时间、每月预算和照护偏好均可追溯。客户明确表示不清楚的安排仍标为未知。另以模拟 Google 文件验证批准前后、撤回和跨案例检索。两项测试独立执行，合成报告不声称引用了私人 Drive。

本机 Windows 通过 397 项单元与服务测试、71 项浏览器测试。真实云端问答、连续语音、手机和业务验收仍待完成。Next.js 16.4.3 报安全警告，公开部署前需处理。以下历史记录按日期阅读。

快速查看：[当前进度与未验收项目](docs/progress.md) · [给 Charles 的资料投喂入门](docs/materials-quickstart.md)。

本机 Google Drive 参考资料新增工程接入：只读授权、目录分页、选择导入与 Charles 复核，之后用于文字访谈和报告检索；默认关闭，真实授权和验证状态见[配置步骤与限制](docs/google-drive.md)。不自动批准全账号资料，也不启用付费 AI 或邮件。

2026-11-04 同步：访谈新增有来源的只读对话记忆与少问策略，报告采用上下文整理、分节指导和本地阅读检查；保留单访谈 Agent、历史版本、原审批与每案例 $8／UTC 每天 $40／每月 $160。最新离线工程验证为 328/328 单测及 5/5 报告主流程浏览器回归，真实模型新流程、目标手机与 Charles 业务验收另行记录。[报告编排说明](docs/report-coauthoring.md) · [两页合成报告示例](docs/examples/aeconn-report-coauthoring-synthetic-20261104.pdf) · [实际验证记录](docs/verification.md)。本仓库仅包含代码、项目文档与明确标记的合成示例，不包含本机业务数据库、密钥、客户上传资料或私人商务报价。

资料库：仅 Charles 复核账号可在“设置”下方上传图片／视频，自动提取、修订和批准后供 AI 参考；顾问、管理员、客户及外部共享账号均不能访问资料库。Windows 本机新增 MP4／MOV／M4V 大视频自动分块上传、压缩切段和中断恢复，配置上限为 2 GB／两小时；满容量和满时长尚未实测。Charles 只能管理已分配给自己的来源案例资料；默认仅该案例可参考，明确勾选不含客户个人信息的通用资料后，同一组织内除公共测试账号外的顾问案例可由 AI 检索，但其他顾问仍不能查看资料库或原件。已提交片段保存在本机，大视频原件请自行保留。[操作与限制](docs/materials.md)。既有 GitHub `main/knowledge` 仍支持 UTF-8 Markdown、TXT、CSV；公开的长期护理海报已有单独[提取文本与处理记录](knowledge/资料处理记录/README.md)，其他图片／PDF／Word 仍需先转文本。[资料检索说明](docs/knowledge.md)。

真实语音分享：本机生产服务运行时执行 `npm run share:live`。专用测试账号与本机共用费用账本和 $8／$40／$160 保护；密钥仅留在原服务，详情见 [真实语音共享说明](docs/sharing-live.md)。

邀请别人体验：`npm run share:demo` 提供临时 HTTPS 地址和两个独立顾问测试账号，强制模拟模式，不读取本机案例或云端密钥。停止用 `npm run share:demo -- --stop`。详见 [共享测试说明](docs/sharing.md)。

面向 Aeconn 真人保险顾问的中文本地 Demo：建立合成客户档案 → 受限客户访谈 → 结束并交还手机 → 内部报告与中文 PDF → 顾问确认两份邮件预览 → Charles 复核。

实现依据：[Notion「02｜可直接复制给 Codex 的开发 Prompt」V1.3](https://app.notion.com/p/406d9731c2408174a24dfa30ff68ee52)。这是合成数据开发检查点，不是获准处理真实客户资料的生产系统。当前分析回复和语音选择器都默认 `mock`，邮件默认 dry-run；这不代表 Charles 首版已就绪。Charles 首版必须接入真实 AI 与真实连续语音，并在目标手机验收。

项目文档：[产品需求 PRD](PRD.md) · [MVP 范围与交付状态](mvp.md) · [逐项验收账本](docs/acceptance.md) · [工程验证记录](docs/verification.md)

顾问与客户长时间真人会谈可选“录音转写＋会后报告”：最多两小时分段录音，结束后转写、核对说话人，再生成来源事实、报告与 PDF。原 AI 客户访谈继续保留，两种模式共用原费用保护。用法、配置和未验证限制见 [会谈录音说明](docs/recording.md)。

![顾问工作区，1440×900 合成数据演示](docs/screenshots/advisor-desktop-1440x900.png)

[查看 390×844 客户助手截图](docs/screenshots/client-mobile-390x844.png)

## 启动

需要 **Node.js 24.x** 和 Git。依赖版本由 `package-lock.json` 锁定。当前原型不需要 API 密钥、本地模型、独立显卡、模型权重、Docker 或额外数据库服务。

Windows PowerShell：

```powershell
git clone https://github.com/ovo0809/AconGlobalBot.git
Set-Location AconGlobalBot
Copy-Item .env.example .env.local
npm ci
npm run dev
```

macOS / Linux：

```bash
git clone https://github.com/ovo0809/AconGlobalBot.git
cd AconGlobalBot
cp .env.example .env.local
npm ci
npm run dev
```

打开 **http://127.0.0.1:3000**。首次访问自动建立当前版本的 SQLite 数据库和合成案例。已有数据库启动前先做一致性备份。

主导航“设置”下方的“已删除案例”可搜索和还原本人案例。选择“彻底删除”并输入“永久删除”后，应用内的对话、事实、所有报告与 PDF、通知预览和复核记录都会移除，无法还原；若客户已无其他案例，也清除客户档案。已下载文件与已有备份需要另行处理。费用仅保留匿名汇总，原费用上限不因删除而重置。

生产模式本地验证：`npm run build` 后运行 `npm start`。自定义 Node 服务同时承载 Next.js 页面、API、SQLite 和语音 WebSocket；不能用 GitHub Pages 承载这些服务。

## 演示账号

| 身份 | 邮箱 | 权限 |
| --- | --- | --- |
| 林顾问 | advisor1@aeconn.example | 仅本人客户与案例 |
| 陈顾问 | advisor2@aeconn.example | 与林顾问数据隔离 |
| Charles | charles@aeconn.example | 仅已交给他的案例 |
| 管理员 | admin@aeconn.example | 账号邮箱及配置，无业务资料权限 |

本地演示密码均为 `AeconnDemo!2026`，可在**首次建库前**用 `DEMO_PASSWORD` 替换。更改环境变量不会修改已存在账号的密码。所有 `.example` / `.invalid` 邮箱为占位，不发送邮件。不要在公开服务器使用这些默认账号密码。

## 跑通一次完整流程

1. 以顾问登录，点击新建客户，填写姓名、生日、性别、电话、邮箱、婚姻状态六项合成资料，并说明采集用途。
2. 开始客户访谈。此时服务端将同一设备会话改为受限模式，原顾问 cookie 也无法读取客户列表、报告、收件人或复核接口。
3. 选择人寿、伤残保险、年金或长期护理。入口只影响提问顺序；每个报告均检查四类需求。
4. 缺少实时服务配置时使用 mock／文字回答。文字与语音共用同一访谈上下文和下一问逻辑；财务金额请明确币种及月／年／一次性周期，可以回答“不知道”或“不愿提供”。暂停后必须主动恢复。
5. 点击结束，停止音频并返回原顾问当前案例，无 PIN。页面提示交还手机，系统无法判断持机人是否已经更换；报告任务写入 SQLite 后由同一 Node 进程后台运行，报告不自动展开或朗读。
6. 明确打开内部报告，核对事实与来源。修正事实需理由，会创建新报告版本；历史版本与 PDF 保留。
7. 邮件预览显示公司和归属顾问两份完整正文及同版本 PDF。点击确认只创建两份 **未发送** dry-run 记录；取消只保存报告。客户邮箱不接收报告。
8. 提交 Charles 复核，然后以 Charles 登录。确认、退回补问、修改意见与进入现有报价流程均需理由，保留复核版本；系统不报价。

## 功能状态

| 功能 | 状态 |
| --- | --- |
| 服务端会话、CSRF、顾问隔离、管理员隔离、客户模式限制 | 已实现并自动测试 |
| 六字段建档、12 个合成场景、文字访谈、未知／拒答、事实来源 | 共享上下文、严格来源与金额校验已有自动测试；真实 AI 质量未验收 |
| 四类别规则、六块报告、中文分页 PDF、版本与复核 | 已实现；规则标记 `demo_unapproved`，未做业务正确率验收 |
| 模型访谈与分析 | 仓库示例默认仍为 `mock`；本机已获授权切换 OpenAI 进行限额内测试，最新真实结果以验收记录为准 |
| 连续语音 | 仓库示例默认 `VOICE_PROVIDER=mock`；本机已配置 OpenAI Realtime 与 `whisper-1` 输入转写，真实服务与手机结果以验收记录为准 |
| 报告任务 | SQLite 后台任务、自动生成、失败重试及重启恢复已通过工程测试；报告只读取保存事实 |
| 邮件 | 完整 dry-run 正文／PDF 已实现；真实传输接口有策略保护，但未配置真实发送服务 |
| 备份／恢复 | SQLite online backup，包含数据库内 PDF 与版本，自动测试通过 |

详细证据与限制见 [验证记录](docs/verification.md)、[决策记录](decisions.md)、[模型及语音配置](docs/providers.md)、[PDF 验证](docs/report-validation.md)。

## OpenAI 验证状态

当前开发检查点保持下面两项默认值，即使系统环境中已有云端密钥也不会自动调用网络：

```dotenv
LLM_PROVIDER=mock
VOICE_PROVIDER=mock
```

用户已选择 OpenAI 作为下一阶段主验证服务。安全密钥已经写入 Git 忽略的本机 `.env.local`；不要上传 GitHub，也不要把密钥粘贴到聊天记录。当前本机模型配置为：

```dotenv
LLM_PROVIDER=openai
VOICE_PROVIDER=openai
OPENAI_API_KEY=<仅存在于本机环境>
OPENAI_MODEL=gpt-6-luna
OPENAI_REALTIME_MODEL=gpt-realtime-2.1
OPENAI_TRANSCRIPTION_MODEL=whisper-1
```

2026-10-27 21:01:44（America/Los_Angeles；UTC 2026-10-28 04:01:44）真实请求 `GET /v1/models` 返回 HTTP 200，证明当前凭证可通过认证，列表中可见 `gpt-6-luna` 和 `gpt-realtime-2.1`。模型出现在列表中不代表该项目具有推理额度，也不代表文字或实时能力已验收。

早期真实探针曾因账户余额不足返回 HTTP 429；该历史阻塞已由用户充值并授权限额内真实测试解决，不再作为当前配置阻塞。是否已通过文字访谈、后台报告、实时音频或目标手机验收，只以 [逐项验收账本](docs/acceptance.md) 和 [工程验证记录](docs/verification.md) 的最新证据为准。Gemini 配置仍作为可选 Provider 保留，选择器允许 `mock|openai|gemini`。

只有 Provider 选择器与所需配置同时满足时，云端能力才启用；文字模型和连续语音可以分别验证。姓名、电话、邮箱和完整生日等建档字段不直接提交给分析模型；用户在自由文本内主动透露的身份信息不能保证完全自动去除，因此仍只使用合成资料。

InterviewAgent 只产生客户可见回复和带严格来源的候选事实，报告 Provider 只产生四类分析。权限、案例归属、状态、收件人、发送批准和人工确认仍由业务层控制。未来如有离线或成本需求，可以在同一边界新增 Ollama Provider；当前没有实现、安装或自动拉取 Ollama 模型，也不保证只替换 URL 就能获得同等质量、延迟或连续语音能力。

手机测试需受信任 HTTPS，电脑 localhost 能录音不代表手机通过局域网 HTTP 能录音。默认只监听回环地址。受控测试步骤见 [迁移与 HTTPS](docs/operations.md)；不应直接将默认 Demo 暴露到互联网。

## 检查与维护

```bash
npm run typecheck
npm run lint
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

GitHub Actions 会重复运行这些检查及 Chromium 浏览器测试。`.env*`、SQLite 文件、日志、测试数据库和输出目录均被 Git 忽略。

```bash
npm run backup -- ./data/backups/manual.sqlite
npm run restore -- ./data/backups/manual.sqlite ./data/restored.sqlite
```

恢复不覆盖原数据库。停止旧服务后，将 `.env.local` 的 `DATABASE_PATH` 改为新的数据库文件，再启动并核对案例、版本和权限。迁移到新电脑必须重新执行 `npm ci`，不要复制 `node_modules`。详见 [运维说明](docs/operations.md)。

## 代码结构

- `app/`：响应式界面和服务端 API。
- `lib/service.ts` / `lib/db.ts`：权限、状态机、来源、SQLite schema、后台报告任务、批准与 Outbox。
- `lib/interview.ts`：共享访谈上下文、下一问、严格 JSON 与事实来源校验。
- `lib/report.ts` / `lib/scenarios.ts`：独立示范规则、合成数据、报告和 PDF。
- `lib/provider-config.ts` / `lib/providers.ts`：集中选择 Provider，隔离 Mock／OpenAI／Gemini 实现与业务逻辑。
- `lib/voice-server.ts` / `lib/browser-voice.ts`：实时语音的服务端中继与浏览器边界。
- `lib/mail.ts`：预览、发送策略、accepted/delivered/unknown 边界及对账流程。
- `scripts/`、`tests/`、`.github/workflows/`：备份恢复、自动验证、CI。

中文 PDF 字体为 Noto Sans CJK SC，遵循随附 SIL Open Font License；见 `public/fonts/OFL.txt`。

### OpenAI 费用与用量

仓库示例默认继续模拟模式；本机已获授权在相同代码上显式启用 OpenAI 测试。本地试用保护阈值为每案例 **$8**、组织每日 **$40**、每月 **$160**（UTC）。费用和用量仅在后台记录，业务界面不展示；预留／待核对金额不会被当作零费用。没有对应费率或额度不足时阻止新的 OpenAI 调用。`whisper-1` 只负责 Realtime 客户输入转写，按 **$0.006／分钟**估算；Realtime 的模型输入与语音回复另行计费。阈值属于应用级保护，不是 OpenAI 最终账单硬封顶；见 [配置与限制](docs/usage.md)。

管理员账号在系统配置页使用“调用对账与结算”：自动检查已保存的完整调用用量，或填写官方依据后预览、确认人工结算并释放剩余预留。其他角色仍不展示费用，旧的缺失用量不会自动当成零费用。具体步骤和边界见 [费用保护说明](docs/usage.md#自动核对与人工结算)。
