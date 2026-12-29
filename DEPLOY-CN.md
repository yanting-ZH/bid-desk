# AI 投标方案生成工作台 · 中国大陆部署指南

首发范围为公开浏览 6 个虚构项目，凭一次性邀请码注册后可创建私有项目、上传文件和调用腾讯云 ADP。线上账号库从空库开始。现有本机账号、标书、生成结果和会话均留在本机。

## 先确认个人能否备案

先向[腾讯云备案支持](https://cloud.tencent.com/document/product/243/59534)说明实际服务。把括号中的省份替换成实际情况即可发送。

> 我在（省或直辖市），计划以个人名义开办一个 AI 投标技术方案工作台。首页公开展示 6 个虚构案例。获邀用户可凭一次性邀请码注册，上传招标文件，由腾讯云 ADP 生成技术方案初稿并下载 Word。每个用户只能看到自己的项目。请问我所在省份允许以个人主体备案并开展这些功能吗？是否需要单位主体、前置审批或生成式 AI 服务相关手续？若将来收费，需另办哪些手续？

腾讯云对[个人网站的内容与主体性质](https://cloud.tencent.com/document/faq/243/19644)有要求。先核实适用主体再买域名和服务器。若需单位主体，先落实实际运营单位，按该单位资料办理。网站名称如实填写。不要在咨询中发送账号密码、AppKey、客户文件或身份证照片。

## 由运营方准备

1. 按核准的主体完成腾讯云实名认证、域名注册和域名实名认证。域名持有人应与备案主体一致。按[首次备案指南](https://cloud.tencent.com/document/product/243/37402)办理，备案通过前不提供公开服务。
2. 本方案建议腾讯云上海地域的轻量应用服务器，Linux x86_64，初期可从 2 核 4 GB 评估。硬件规格是建议。按[腾讯云备案资源要求](https://cloud.tencent.com/document/product/243/18908)，轻量服务器选中国大陆包年包月，累计购买至少 3 个月，备案期间剩余至少 1 个月，绑定符合要求的境内公网 IP，带宽大于零。用于备案的轻量服务器不支持绑定 EIP。
3. 在同一地域准备私有 COS 桶，关闭公共读写及跨境复制。为应用单独创建仅可读、写、删除该桶 `projects/*` 对象的子账号凭证。保留桶名的 APPID 后缀。工作台使用 [COS 的 S3 兼容接口](https://cloud.tencent.com/document/product/436/37421)。
4. 在腾讯云控制台轮换曾在聊天中出现的 ADP AppKey，撤销旧值，按需更新本机服务端配置。确认工作流已发布，并向腾讯云核实模型、工作流、插件、文件、推理、日志、备份和下游服务的数据处理位置及保留方式。无法确认都在中国大陆时，先暂停真实生成。配置项只能记录人工确认。
5. 按实际运营主体和服务方式确认隐私说明、文件授权与删除方式、生成内容标识及其他适用手续。正式开放前落实用户告知和必要授权，设置 ADP 用量预警，邀请码仅控制注册名额。
6. 备案通过后，将域名解析到主机，准备匹配域名的有效 HTTPS 证书链与私钥。公网业务只开放 80 和 443，SSH 仅允许管理员来源。禁止把 3000 端口直接映射到公网。正式站不使用临时隧道或境外中转。

## 离线安装

安装支持 Compose v2 的 Docker Engine。将压缩包及同名 `.sha256` 文件通过受控渠道放入服务器专用空目录。以下命令在该目录执行。安装包包含两个 Linux amd64 镜像，无需访问外部镜像仓库。

```sh
umask 077
sha256sum -c bid-desk-cn-linux-amd64.tar.gz.sha256
tar -xzf bid-desk-cn-linux-amd64.tar.gz
sha256sum -c SHA256SUMS
docker load -i images.tar
mkdir -p certs
cp -n deploy/production.env.example .env.production
chmod 600 .env.production
```

任一校验失败时停止部署。在服务器上将证书链放到 `certs/fullchain.pem`，私钥放到 `certs/private.key`，限制私钥只能由管理者和代理容器读取。使用受控的服务器编辑器填写 `.env.production`。不要把密钥发到聊天、命令历史、工单或版本库。

| 变量 | 内容 |
| --- | --- |
| `BID_DOMAIN` | 已备案站点的小写域名，不带协议、端口或路径。签名下载地址自动使用该域名的 HTTPS 地址。 |
| `BID_ICP_NUMBER` | 网站完整备案号，含站点序号。页脚自动链接工信部。 |
| `BID_INVITE_HASHES` | 用管理员本机 `.data/production-invites.env` 的完整摘要行替换模板对应行。不要上传明文邀请码。 |
| `TENCENT_ADP_APP_KEY` | 轮换后用于腾讯云版应用的新密钥。默认超时 600000 毫秒。 |
| `BID_ADP_MAINLAND_CONFIRMED` | 默认 0。完成上述地域核实后方可设为 1。 |
| `S3_REGION`、`S3_BUCKET` | 上海地域为 `ap-shanghai`，填写实际私有桶全名。 |
| `S3_ACCESS_KEY_ID`、`S3_SECRET_ACCESS_KEY` | 限权 COS 子账号的 SecretId 与 SecretKey。 |

```sh
docker compose --env-file .env.production config --quiet
docker compose --env-file .env.production up -d --no-build --pull never --wait
docker compose --env-file .env.production ps
```

## 现场验收

- 检查 HTTP 跳转、HTTPS 证书、备案号及链接。访问站点的 `/api/health` 应返回 200，`/api/config` 的 `devTunnelEnabled` 应为 false，`nonTextFileSupported` 应为 true。这些检查无法证明 ADP 已实际下载文件。
- 用隐私窗口验证游客可浏览示例但无法生成。用测试专用的正式邀请码注册，确认仅可使用一次。用第二个账号检查项目隔离。
- 使用虚构的招标文件跑通资料收集、COS 上传、ADP 通过 10 分钟签名链接下载、生成、Word 导出和删除。检查原件不能匿名直接下载，过期链接不能使用。请勿开启包含查询参数或请求正文的日志。
- 按[腾讯云备案号悬挂指引](https://cloud.tencent.com/document/product/243/61412)，开通网站后 30 日内申请公安联网备案。获批后按平台给出的图标和链接在 30 日内完成页脚展示。当前版本仅自动显示 ICP 备案号，公安备案信息需获批后补入并重新构建。

## 邀请码与维护

- 在管理员本机源代码目录执行 `npm run invite -- 10 --production` 可追加 10 个正式邀请码。新明文保存在 `.data/production-invites-时间戳.txt`，仅通过私密渠道逐人发放。用更新后的摘要行替换服务器配置，等待生成任务结束再执行上述启动命令。已核销记录随数据库保存。测试环境使用 `npm run invite -- 5`，两组互相独立。
- 只运行一个工作台实例。SQLite 数据库和核销记录在 Docker 的 `projects` 持久卷，原件在私有 COS。定期暂停写入，待生成结束后停止工作台，备份完整数据卷及对应 COS 原件，保存在受控的中国大陆存储并演练恢复。请勿执行 `docker compose down -v`。更新前保留旧部署包和一致性备份。
- 定期检查证书到期时间。更换证书后用 `docker compose --env-file .env.production restart proxy` 重载。不要把包含环境变量的完整配置或容器信息贴到工单。
- 维护者可在有 Docker、Node.js 24、tar 的开发机拉取源码 `compose.yaml` 指定摘要的 Caddy Linux amd64 镜像后执行 `node scripts/package-cn.mjs` 重新构建。交付 `release/` 中的压缩包及其校验文件，服务器上的配置和持久卷单独管理。
