# Google Drive 只读参考资料

## 历史研究摘录

已读过的 Google 文档或幻灯片可由本机复核角色将选定的原文、定位信息与整理稿送入待复核区。原件未改变，摘录不代表已核对整篇、图片或演讲音频。来源案例必须已分配给当前复核人，初始范围只限该案例。

在 Drive 资料处理列表选择摘录，查看原始片段与待核稿。核对出处、时效、权利、隐私与用途。点击复核通过时，服务端须以 Demo 自己的授权重新读取原文件，核对文件身份、版本、权限和逐行摘录；验证失败不批准。只有确属不含客户信息的通用资料才可勾选公司通用范围。后续检索仍检查在线版本和访问权限。

## 如何确认已使用（2026-12-22）

在复核账号的资料库确认资料范围匹配、复核已通过且 Drive 原文件版本可核验。模拟长期护理费用问答仅使用支持当前问题的询价项目。报告第五部分把问题关联到资料编号、版本摘要和复核正文行号。仅被检索到不算引用，四类分析另行记录。撤回不改变历史快照。

研究日志、云盘目录和上传资料均不能代替 Drive 的批准记录。合成对照只验证应用逻辑，不能用来确认真实账号已授权或已导入。

### 如何判断检索是否生效

在隔离环境运行 `node --import tsx --test tests/google-drive-library.test.ts`。2026-12-18 的合成对照用例以同一口语问题验证批准前无片段、批准后出现唯一修订版本、撤回后重新为空。跨案例和无关查询也为空。详见[复测记录](verification.md)。

真实验收需在本机单独核验账号、只读授权及批准范围，并在检索预览中对照原件版本。研究报告、离线阅读记录和 Codex 连接状态都不能替代上述步骤。

## 当前边界

本机 Demo 新增独立 Drive 适配，沿用一个 InterviewAgent、SQLite、已有知识排序与人工复核。默认 `GOOGLE_DRIVE_ENABLED=off`；Codex 的 Drive 插件授权不会复制给 Demo。没有新增依赖、向量库、付费提取或邮件传输。

- 全账号范围是“可以列出参考文件的目录”，不是自动下载或自动批准全账号资料。点击读取目录才请求元数据，每页最多 100 项，按 Google 返回的 `nextPageToken` 继续；`incompleteSearch` 会显示提示，未加载页不能视为已扫描。
- Charles 在自己的已分配案例下选择导入正文，默认只用于该案例；明确确认通用资料不含客户个人信息，才可批准为同组织通用参考。顾问、客户、管理员及共享测试账号不能访问目录、原件或复核接口。
- 支持 Google Docs、Google Slides 的纯文本导出，以及 UTF-8 TXT、Markdown、CSV。每份正文不超过 64 KB，组织历史最多 60 份。超限直接拒绝，不截断后标记完整。幻灯片/文档中的图片、视频和版面不会被识别；Sheets、PDF、Office、Drive 图片/视频暂不通过此入口导入。原有本机图片/视频上传处理仍保留。
- 已批准快照保留文件 ID、版本、修改时间、纯文本提取范围、原文/复核稿、操作者和处理记录。源文件变化时重新导入生成新的待复核记录，旧原文和报告引用快照保留。
- 每次文字访谈和报告生成通过同一 `loadCaseKnowledge()` 排序，最多 4 个相关片段、总计 6 KB；查询不发给 Google、没有付费 embeddings。知识不能作为客户事实来源，不扩大为产品推荐、报价、核保或申请。
- 当前实时语音仍采用建连时的固定知识快照；本次未修改其逐响应来源协议，不宣称连接内每个新问题都会重新检索 Drive。真实语音、实际 OAuth 和业务准确性均需各自验证，不能用模拟结果替代。
- 每次使用前核对已批准文件的 Drive 元数据；撤回、删除、重新批准或案例权限变化优先于在途读取。无法核实则不使用该资料，并把不含私有原文的提示保存在知识上下文及报告中。历史报告不回写。

## 第一次配置

1. 在 Google Cloud 为存放资料的账号启用 Google Drive API，配置 OAuth 同意屏幕及测试用户，创建“桌面应用”OAuth 客户端并下载 JSON。把文件放在 Git 仓库之外，例如 `D:\Google OAuth JSON`。不要把配置内容发到聊天或提交 Git。
2. 先在本机 `.env.local` 配置 `GOOGLE_DRIVE_EXPECTED_ACCOUNT=获准的公司Google邮箱`，作为首次授权和运行时共同的账号约束。项目启动和脚本会拒绝账号不匹配或账号归属未核实的凭证，即使已有可用缓存令牌。项目公开示例不保存实际邮箱。在项目目录运行以下命令，将文件路径替换成实际文件名；`org-demo` 是本机合成 Demo 的组织，其他组织必须使用自己的组织 ID：

   ```powershell
   npm run drive:authorize -- --client-json "D:\Google OAuth JSON\实际文件名.json" --org org-demo --account "目标 Google 邮箱" --authorization-page "tmp\google-drive-authorization.html"
   ```

3. 授权脚本读取同一项目账号约束，`--account` 若另行指定必须与约束一致；授权页面优先提示指定账号，并在 Google 返回后核对实际身份。用正常的电脑 Chrome/Edge 打开生成的本机临时 HTML，点击链接进入 Google 官方页面。登录与同意由本人完成，核对请求是 Drive **只读**。临时授权链接十五分钟过期；不要分享该页面。不绕过 Google 安全拦截，账号或应用设置不正确时回 Cloud 控制台处理。
4. 脚本核对 PKCE、随机 state、单次本机回调和返回 scope，并通过只读 Drive `about` 核对实际授权账号是否与指定邮箱一致；不一致不会保存。取得离线 refresh token 后，用 Windows CurrentUser DPAPI 加密保存到当前用户 `%LOCALAPPDATA%\Aeconn\GoogleDrive`。令牌、授权码及客户端配置不进入前端、业务 SQLite、日志或仓库；访问令牌只放内存。
5. 成功后在本机环境配置中显式设置 `GOOGLE_DRIVE_ENABLED=on`，保持 `LLM_PROVIDER=mock`、`VOICE_PROVIDER=mock`、`RECORDING_PROVIDER=mock`、`MAIL_MODE=dry_run` 和预算 `8/40/160`，再重启 Demo。失败不自动开启连接，也不自动选择 AI Provider。
6. 用 Charles 复核账号进入“资料库 → Google Drive 参考资料”，读取目录 → 选文件与案例 → 导入待复核区 → 核对原文并修订 → 确认范围 → 复核通过。可展开“测试问题检索（不调用 AI）”输入合成问题，查看实际检索片段、来源与版本。

授权拒绝/过期不删除已有报告。External 应用保持 Testing 时，Drive 离线授权通常七天需要重连；按同样本机流程重新授权。没有凭证或未实测的项目，在验收中继续标记未确认。

## 验证分类

- 模拟：假 Google HTTP/OAuth、临时合成 SQLite、权限/版本/失效/并发/共享隔离与浏览器界面回归。
- Windows 凭证存储：使用合成随机凭证实际验证 DPAPI 加密和解密，测试后移除该合成文件；不读取已有账号凭证。
- 真实 Google：须在用户完成官方同意后，单独验证只读清单、选择的合成/公司参考文档导入、刷新授权和检索。未执行时不得标记通过。
- 真实 AI/语音、目标手机：本轮不调用付费 API，不进行设备验收。模拟模式不会生成真实云端知识问答。

每案例 $8、UTC 每天 $40、每月 $160、原费用账本和预留、顾问确认、Charles 复核及邮件 dry-run 不变。默认不开启自动全盘扫描或定时付费任务。

官方协议依据：[Desktop OAuth](https://developers.google.com/identity/protocols/oauth2/native-app)、[Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)、[files.list](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list)、[导出格式](https://developers.google.com/workspace/drive/api/guides/ref-export-formats)、[刷新令牌有效期](https://developers.google.com/identity/protocols/oauth2#expiration)。
