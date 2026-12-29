# 项目数据库和招标文件存储

工作台使用 Node.js 24、SQLite 和 Drizzle ORM。可以在 Windows 双击 `启动工作台.cmd`。命令行启动时先执行 `npm run build`，再执行 `npm run tunnel`。同一份数据库同时只运行一个后端实例。

## 本地开发与发布

访问 [本机工作台](http://127.0.0.1:3000/)。双击启动脚本只监听本机回环地址。localhost 与 127.0.0.1 的会话 Cookie 相互独立。更新版本前请等待现有任务结束，再重启工作台。

- 运行 `npm run invite -- 5` 创建 5 个本地测试邀请码，重启后生效。每个码限注册一个账号，已注册账号可直接登录。邀请码明文仅保存在本地 `.data/local-invites-时间戳.txt`。服务端读取 `.data/invitations.sha256`，若设置了 `BID_INVITE_HASHES` 则优先使用环境变量。没有有效邀请码时拒绝注册。
- 游客演示不需要云服务。真实生成需要在服务端配置 ADP 和可由腾讯云直连的境内 HTTPS 签名下载域名 `ADP_PUBLIC_FILE_BASE_URL`。使用 `GET /api/config` 检查 `nonTextFileSupported` 和 `fileMode`，配置标识不能替代云端下载验证。
- 临时隧道默认关闭。仅在隔离的虚构数据测试环境可显式设置 `BID_ALLOW_TEST_TUNNEL=1` 并重启后使用 `npm run dev:tunnel`。第三方服务可能在境外中转，涉及真实资料时始终保持关闭。正式环境禁止临时隧道。
- 中国大陆发布请按 [部署指南](DEPLOY-CN.md) 操作。生产邀请码与测试码独立。运行 `npm run invite -- 10 --production` 后仅使用 `.data/production-invites.env` 中的摘要配置服务器。明文码由管理员单独保管，切勿打包上传。

## 项目及身份

建表 SQL 位于 [server/schema.sql](server/schema.sql)，Drizzle 声明位于 [server/schema.mjs](server/schema.mjs)。工作台默认将结构化数据保存到 `.data/projects.sqlite`，可以用 `BID_DATA_DIR` 更换整个数据目录。

| 数据 | 保存方式 |
| --- | --- |
| 主键和归属 | `id` 是小写 UUID。服务端从已验证的会话读取账号 UUID，作为 `owner_user_id`。项目负责人 `owner` 只是业务字段。 |
| 项目信息 | `name`、`bidder`、`deadline`、`owner`、`notes`、`requirements`。截标日期保存为 YYYY-MM-DD，未填时为 NULL。 |
| 文件 | `file_name`、`file_type` 和字节数 `file_size`。数据库只保留文件描述、存储位置标识 `storage_id` 和每个文件独立的随机签名密钥 `file_secret`。 |
| 生成 | `adp_conversation_id` 与归属用户共同引用第一阶段会话。任务编号 `attempt` 阻止旧请求覆盖新结果。成功后写入 Markdown 正文 `result_text`，失败时记录 `error_code` 和 `error_message`。 |
| 时间 | `created_at`、`updated_at`、`last_run_at`、`completed_at` 使用 Unix 毫秒。重试刷新开始时间，清空上次结果和错误。历史项目没有准确生成时间时保留 NULL。 |

单列索引覆盖用户、状态和创建时间。联合索引覆盖用户的全部项目及按状态筛选的项目，均按创建时间和 UUID 降序排列。

### 登录与游客演示

- 工作台默认开放游客演示。6 个原始样例保存在 `server/demo.mjs`，可筛选、查看详情和导出示例 Word。演示进度和示例正文均为静态内容，不调用 ADP，也不写入真实项目表。
- 使用右上角的“注册”并填写一次性邀请码创建账号。用户名可用中文、字母、数字及 `. _ @ -`，长度 2–64 个字符，忽略大小写。密码为 8–128 位。注册成功后自动登录。也可直接访问 [登录](http://127.0.0.1:3000/#/login) 或 [注册](http://127.0.0.1:3000/#/register)。
- 账号保存在 SQLite 的 `users` 表中，密码使用独立随机盐和 scrypt 派生。会话保存在 `sessions` 表中，仅存令牌摘要、账号 ID 和有效期。浏览器通过 HttpOnly 的 `bid_auth` Cookie 保持登录 7 天。退出会撤销该次会话，刷新或重新登录不会改变项目归属。请妥善保管数据库、备份和会话凭据。
- 旧版本的 `bid_session` 只标识原浏览器，不能证明真实账号归属。已有项目及原件保留，未自动转给任何新账号。若需迁移，请先验证归属，再处理旧记录和关联的 ADP 会话。

## 文件存储

对象键固定为 `projects/{UUID}/tender-file.{扩展名}`，用通过校验的小写扩展名构造，不拼接用户文件名。支持 PDF、DOCX、TXT，并兼容既有上传流程的 DOC。单文件上限 20 MB。

- 本机默认使用 `OBJECT_STORAGE=local-r2`。Miniflare 将 R2 模拟桶持久化在数据目录的 `r2` 子目录。备份或搬迁时需要同时保留数据库和该目录。模拟器只监听回环地址。
- 生产使用 `OBJECT_STORAGE=s3` 接入中国大陆地域的腾讯云 COS 私有桶。使用部署模板提供的地域端点和包含 APPID 的桶名，禁用公共读写和跨境复制。只允许服务端子账号读取、写入和删除该桶 `projects/*` 中的对象。不要把凭证写入前端或提交到版本库。
- 更改存储配置只影响后续上传。原先的本机文件仍从本机 R2 读取。已写入云端的项目通过桶标识限定读取位置，切换到另一桶前应单独迁移原件和更新映射。
- 提交失败时清理未入库的对象。删除项目时，数据库事务同时撤销访问和登记待删除对象。对象删除失败后，下次启动从 `pending_deletes` 继续清理。

## 接口

账号请求需要携带有效的登录 Cookie。游客操作真实项目、收集资料或生成方案时返回 401 和“请先登录”。列表只返回摘要，详情包含正文及失败信息。跨用户访问详情、修改、原件、导出、重试和删除均返回 404。禁止提交用户归属、状态或签名密钥等受保护字段。

| 请求 | 用途 |
| --- | --- |
| `GET /api/auth/session` | 返回当前用户 ID 和用户名，游客返回 `user: null`。 |
| `POST /api/auth/register` | JSON 提交 username、password 和 inviteCode，成功返回 201 并建立会话。 |
| `POST /api/auth/login` | JSON 提交 username 和 password，成功后更新会话。 |
| `POST /api/auth/logout` | 撤销会话并清除登录 Cookie。 |
| `GET /api/projects` | 游客仅查询静态样例，登录后仅查询自己的项目。可选 `?status=running`，允许 draft、ready、running、success、failed，非法值返回 400。 |
| `POST /api/projects` | JSON 创建草稿，必填 name、bidder。multipart 表单带 file、conversationId、requirements 和项目信息时保存为 ready。 |
| `GET /api/projects/:id` | 读取自己的项目详情。 |
| `PATCH /api/projects/:id` | 修改业务字段。生成中禁止修改，生成成功后锁定生成要求。 |
| `POST /api/adp/collect` | 获取当前会话的 ADP 资料要求和 conversationId。 |
| `POST /api/projects/:id/generate` | 上传并生成，或用空 POST 启动 ready 项目及重试 failed 项目。接受任务后返回 202。 |
| `GET /api/projects/:id/original` | 项目所有者读取原件。 |
| `GET /api/projects/:id/document` | 下载已完成的 Word 方案。 |
| `DELETE /api/projects/:id` | 删除项目、关联会话和对象，撤销旧下载链接。 |

仅 ADP 文件入口 `GET/HEAD /api/projects/:id/file` 使用有效期十分钟的 HMAC-SHA256 签名。校验项目 ID、过期时间和签名后，服务端从对象存储读取并转发文件。持有完整有效链接者在到期前可以读取原件，请勿分享。临时隧道只转发该路径。

## 旧库升级和验证

启动时检测旧表中的 `file_data`。在写事务中逐个复制文件，读回并校验 SHA-256，从原 ADP 会话取得归属用户，核对项目数量和外键后再切换表。失败时回滚数据库，重启会复核之前已写入的对象。迁移时保留原会话、项目 ID 和结果。旧浏览器缓存及演示记录没有可信的用户归属，不自动合并或删除。

执行 `npm test` 可复查游客权限、账号注册和退出、跨用户隔离、签名、迁移回滚、R2 重启读取、S3 兼容请求、ADP 流式生成、超时重试和 Word 导出。测试使用本机隔离服务，不消耗腾讯 ADP 额度。
