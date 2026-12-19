# Aeconn 已复核资料应用检查（2026-12-11）

> 2026-12-18 补记。本文保留初次检查时的现象和当时的配置。后续修复见文末，最新[工程复测](verification.md)已核对合成案例、口语检索、来源和 PDF。不能据此推断生产环境的 Drive 授权或批准资料数量。

## 结论与范围

结论：参考资料接入链路存在，权限及来源隔离在本轮离线测试中通过；尚不能宣称真实 AI 已能稳定依据客户问题回答、避免重复并生成可靠公司报告。模拟模式本身不执行知识驱动的模型回答。发现了可复现的 mock 事实／报告错误，需优先修复。

审查基线：`codex/google-drive-reference-20261110`，HEAD `2c72179568359552900c27c0a9c62fd48cc8ffe3`，包含本机已有未提交修改，不能将本结论当成纯 GitHub HEAD 的验证结果。未修改应用源代码、客户数据库、资料批准状态或 Drive 原件。

研究控制器为 `paused_budget`、无运行锁；每日自动任务为 `PAUSED`。本轮未读取新的 Drive 原件。配置文件中 LLM／VOICE／RECORDING 均为 mock，邮件 dry_run；预算仍为每案例 $8／每日 $40／每月 $160。核对的是本机配置及数据库，不推断某个既有进程已重载配置。

## 数据实际接入

通过 node:sqlite readOnly 连接检查配置默认数据库，仅输出资料状态汇总，不读取密钥或输出客户原文。

- `drive_documents` 表尚不存在：此数据库没有经 Demo 导入／复核的 Drive 文件记录。研究目录的已读／分类／研究复核记录不是产品的批准快照。
- 上传资料：2 份 approved，1 份 needs_review；2 个批准快照。
- 其中 1 份 approved 为 case 范围，但来源案例已删除，`approvedMaterialDocuments` 正确排除。
- 另 1 份为 organization 范围，来源案例有效，实际返回 1 份 reference_only 资料。
- 对该资料使用真实本地检索函数：“长期护理”命中 3 个片段；“失去自理能力后请人照顾怎么办”没有命中；“量子计算”没有命中。只记录命中行号，不复制资料正文。
- 以上是纯查询检索诊断。正式服务 query 还拼接主题、已有事实和最近四条客户消息，可能补救命中，也可能稀释当前问题；不能把纯查询结果冒充所有真实会话的结果。
- GitHub／本地 knowledge 是另外一条路径。本仓库有长期护理海报提取文本；本轮未访问 GitHub 网络，未核验运行中远端缓存的新鲜度。

证据：`lib/materials.ts:265` approvedMaterialDocuments；`lib/google-drive-library.ts` approvedDriveDocuments；`lib/material-knowledge.ts:7` loadCaseKnowledge；`lib/service.ts:101` knowledgeQuery。

## 实际验证

所有 Node 检查预加载 `tmp/knowledge-audit-20261211/no-network.mjs`：默认 mock、清除测试进程中的云端密钥、禁用真实 fetch 和 socket。适配器测试自行安装假 fetch 和合成令牌，未访问真实 OpenAI／Google。测试用临时 SQLite，未调用应用 db() 初始化真实库。

第一组：

```text
node --import ./tmp/knowledge-audit-20261211/no-network.mjs --import tsx --test --test-reporter=tap tests/interview.test.ts tests/interview-focus.test.ts tests/interview-research.test.ts tests/knowledge.test.ts tests/knowledge-integration.test.ts tests/google-drive-library.test.ts tests/google-drive-service.test.ts tests/report.test.ts tests/report-editorial.test.ts tests/report-presentation.test.ts
```

128/128 通过。第二组同样预加载隔离器，运行 tests/service.test.ts、tests/materials.test.ts、tests/providers.test.ts：60/60 通过。合计 188/188，0 失败、0 跳过。这不是新增探索场景全部通过。

覆盖：已知事实复用、明确短未知／拒答跳过、单项补问、跨案例来源拒绝、假上游接收参考内容、伪造知识编号拒绝、未批准资料排除、组织／案例边界、撤回／改版后的引用限制、报告六部分与来源、历史 PDF 不变、后台报告和审批边界。

新增独立合成服务流程：创建案例 → ltc 访谈 → 多字段回答 → 未知 → 拒答 → 结束 → processReportJobs → PDF。成功生成报告，数据库 ai_usage_calls=0；发现下述内容错误。此合成库刻意无参考资料，用来隔离事实／报告问题，不能拿它证明资料链路失效。

PDF：生成 3 页 A4，117240 bytes；用 Poppler 渲染并实际检查全部 3 页，中文、页码、六部分可读，未见明显乱码／重叠／截断。内容质量没有通过：文字排版正确不代表业务结论正确。该 PDF 仅是错误复现证据，不可作为公司正式报告发送。

## 已确认问题与限制

### F1 / P1：带主题的未知被当成存在保障，报告形成错误判断

复现：助手询问“针对照护，您已经做了哪些准备？”，客户回答“照护安排还不知道。”。

实际：existing_ltc 保存为 reported_unverified，值为整句；报告写“已陈述存在照护安排，应先复核范围、限制与目标”，并继续问现有安排的等待期与限制。

证据：`lib/interview.ts:773` parseGroundedAnswer 只先匹配 shortAbstention，非金额字段随后直接返回普通有值事实；`lib/report.ts:89` analyzeDemo 据此生成 review_existing。完整消息／事实／报告在本地 workflow.json。本问题在 mock 服务全链路复现；没有证据判断真实模型会以同样频率发生。

最小修复建议：按当前字段识别有明确主题的未知／拒答并存 null；保留“已知保单但条款未知”等部分未知语义；报告不能把未知叙述判作已有保障。验收需覆盖纯未知、主题未知、部分未知和既有确认事实保护。

### F2 / P2：mock 对话记忆与报告事实不一致

同一客户首答包含目标、明年开始、500美元/月预算、回国养老偏好。对话跳过部分已知主题，但数据库只存当前问题 goal 的整段原话和后续 existing_ltc，未分别保存 horizon/budget/care。报告仍列目标时间待补充；后续“预算不方便透露”没有成为独立 budget 拒答事实。

证据：`lib/service.ts:140` respondToText 的 mock 分支只解析 current_question；`lib/providers.ts:319` mock interviewWithProvider 返回 null；`lib/service.ts:153` finalizeInterviewFacts 在 mock 下没有补提取；buildInterviewContext 的记忆只负责计划、不等于持久事实。

最小修复建议：只对现有严格来源解析可支持的分句分项保存，无法可靠解析的保留原文和待核对，不能为提高完成率编造字段；新增“口头已知 → 保存事实 → 报告”一致性测试。不能简单把全部对话记忆复制为已确认事实。

### F3 / P2 能力差距：词面检索不保证口语同义召回

证据：`lib/knowledge.ts:345` 附近 terms 与 `rankKnowledgeSources:389` 为英文 token／中文二字片段重合排序；实际可用资料对“长期护理”命中，而上述自理能力问法不命中。合成单文档也复现相同语义问法漏检。

建议先补四主题的有限同义词、客户最新问题权重和离线检索用例；无需新增付费 embedding 或向量库。应同时验证无关问题仍不误匹配。现有主题拼接可能补救，因此当前证据不证明每次口语访谈都会漏检。

### 有界探针：口语目标的防重复守卫覆盖不足

输入尚无保存 goal 事实，“就是怕我哪天不在了，家里两个娃没钱念书。”，buildInterviewContext answeredTopics 为空，nextInterviewTurn 再问“这次最想先解决什么？”。证据：`lib/interview.ts:250` 与 `:270` 附近关键词模式；probes.json。

这是直接函数输入测试，不是客户完整 UI 的必现缺陷：正常 mock 初问会把该回答存入 goal，此后可以避免重复。它说明当模型没有提取到 goal 或信息在非目标轮次出现时，本地守卫无法仅凭这段语义补救。真实模型表现未测，不把此探针升级成全流程失败。

## 可以保持与尚不能验收的部分

- 已批准上传资料的案例／组织隔离、删除来源案例排除、未复核排除、引用编号及快照校验，本轮证据支持保留。
- 简短明确“不知道／不想说”、已识别多主题、单轮补问规则通过现有测试，但不是任意自然语言都能识别。
- `MockLLMProvider.analyze`（lib/providers.ts:215）仅调用 demoFallback(facts)；mock interviewWithProvider 返回 null。模拟模式可测试检索、状态和报告管线，不能验证模型根据资料作答。
- 假上游测试证明知识传入真实适配器的提示并校验引用，不证明真实模型会正确理解。
- `lib/voice-server.ts:240` refreshContextForFutureTurns 会用 connectionKnowledge 覆盖刷新后的 referenceKnowledge：语音事实上下文会更新，资料仍锁定建连快照。原 PRD 已明确这一限制；“随客户每个新问题重新选资料”的语音能力目前未验证／未实现为动态片段更新。本轮未启用真实语音。
- 没有执行真实 OpenAI、真实 Google 授权复核、浏览器端到端、麦克风／目标手机或 Charles 业务验收。

## 下一步最小顺序（本轮未实施）

1. 修复 F1 的未知／拒答语义到报告误判。
2. 修复 F2 的 mock 保存事实与已回答信息不一致。
3. 为 F3 增加有界同义检索与最新问题测试。
4. 从研究成果选择少量四主题资料，走现有 Charles 复核／范围批准流程形成真正的产品资料集；不批量自动批准研究文件。
5. 后续另行评估实时语音资料更新和少量真实效果测试；本轮不改变费用或模式。

## 本机证据

`tmp/knowledge-audit-20261211/` 下保留：tests.tap、service-tests.tap、probes.json、workflow.json、workflow-report.pdf、workflow-page-1.png 至 3.png、只读 inventory/scope-check 脚本及 no-network.mjs。内容探针全部是合成客户；实际资料仅保留计数、覆盖行号及资格状态，不复制客户原文。

## 2026-12-11 原例修复结果

本轮后续已修复 F1、F2 在同样合成会话中的表现，并改善 F3 的有限口语召回。原始审查及错误文件保留，不改写历史证据。197项回归、typecheck、lint通过；新报告与检索对比见 tmp/knowledge-audit-20261211/workflow-after.json、workflow-report-after.pdf、probes-after.json、fix-verification.json。详细范围、额外保护测试和未完成的语义边界见[工程验证](verification.md)最新节。不能把本次修复当成真实模型或所有否定语义已验收。
