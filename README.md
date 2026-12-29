<div align="center">
  <img src="docs/mark.svg" width="58" height="58" alt="Bid Desk" />
  <h1>Bid Desk · AI 投标方案生成工作台</h1>
  <p>把招标文件和技术评分要求整理为一份可核对、可编辑的 Word 技术方案初稿。</p>
  <p>
    <strong><a href="https://yanting-zh.github.io/bid-desk/">打开在线演示</a></strong>
    &nbsp; · &nbsp;
    <a href="https://yanting-zh.github.io/bid-desk/#/new">体验三步创建</a>
    &nbsp; · &nbsp;
    <a href="https://yanting-zh.github.io/bid-desk/#/project/XM-2026-004">查看示例方案</a>
    &nbsp; · &nbsp;
    <a href="https://yanting-zh.github.io/bid-desk/examples/XM-2026-004.docx">下载示例 Word</a>
  </p>
</div>

[![项目管理页面，包含六个示例项目和按状态筛选的侧栏](docs/screenshots/workbench.png)](https://yanting-zh.github.io/bid-desk/)

## 一分钟看懂这个项目

假如你要为一家图书馆编写数字化采购方案，招标文件要求说明原件保护、加工质量和成果交接。你可以在同一个页面对照原文和方案，检查每项要求是否落实到了具体措施，再把初稿交给同事补充证明材料。

1. 打开[图书馆采购项目](https://yanting-zh.github.io/bid-desk/#/project/XM-2026-004)，切到「招标文件原文」查看采购要求。
2. 回到「生成结果」，在目录里选择「二、加工与质检」。表格把原件交接、影像采集和目录挂接分别对应到核查要点和交付材料。
3. 找到末尾的 **待人工补充**，点击「下载Word文档」。打开文件可编辑正文和表格，尾页附有提交前审核清单。

**公开演示无需登录。** 6 个项目、招标文件节选和方案均为虚构示例。演示只读取静态内容，不接收真实文件或账号，不调用腾讯云 ADP。试用快捷标签后看到的仍是预设方案。

<details>
<summary><strong>展开查看生成要求与方案正文</strong></summary>

#### 设定写作要求

![生成要求编辑区和覆盖评分项、禁止虚构等快捷标签](docs/screenshots/requirements.png)

#### 核对原文、跳转章节与下载 Word

![图书馆数字化采购项目的章节目录、质量检查表和待人工补充事项](docs/screenshots/proposal.png)

</details>

## 完整工作台能做什么

| 工作阶段 | 支持的操作 |
| --- | --- |
| 管理项目 | 按状态筛选项目，查看招标单位、负责人和截标时间。使用一次性邀请码注册，登录后只显示自己的项目。 |
| 准备材料 | 填写基本信息，拖入一份 PDF、DOC、DOCX 或 TXT 文件，最大 20 MB。可替换文件、修改生成要求或插入快捷标签。 |
| 生成初稿 | 先向腾讯云 ADP 查询本次需要的资料，再复用会话提交文件和要求。服务端异步处理，可离开详情页，稍后回来查看。 |
| 审核结果 | 按章节查看 Markdown 正文、表格和列表。TXT 支持原文预览，PDF 和 Word 支持下载原件。生成失败可查看原因并重试。 |
| 交接修改 | 复制全文或导出包含封面、原生标题、可编辑表格和审核清单的 `.docx` 文件。 |

> AI 输出仅作初稿。提交前应核对评分项、资质证书、人员履历、客户案例及金额。缺少证据的内容需要人工确认。

## 在本机运行

准备 **Node.js 24** 和 npm。在仓库根目录执行以下命令即可浏览游客示例，无需配置云服务。

```bash
git clone https://github.com/yanting-ZH/bid-desk.git
cd bid-desk
npm ci
npm run dev
```

打开 [本机工作台](http://127.0.0.1:3000/)。Windows 用户安装依赖后也可双击 `启动工作台.cmd`。使用同一份 SQLite 数据库时只运行一个服务实例。

### 试用独立账号

在项目目录执行 `npm run invite -- 5`，重启工作台。打开命令提示的本机文件，取一个一次性邀请码，在「注册」页面创建账号。新账号的项目列表默认为空，游客案例不会进入个人空间。

### 接入真实生成

1. 将 [`.env.example`](.env.example) 复制为本机 `.env`，只在服务端填写 `TENCENT_ADP_APP_KEY` 和相应的 `TENCENT_ADP_CHANNEL`。腾讯云版使用 `cloud`。
2. 为 `ADP_PUBLIC_FILE_BASE_URL` 配置 ADP 可直接下载文件的受信任 HTTPS 域名。该域名需要把签名下载请求转发至当前服务，保留查询参数。localhost 和工作流聊天预览页均无法提供此下载能力。
3. 重启后使用虚构文件跑通生成、导出和删除。真实调用会消耗应用额度。处理实际标书前请确认已获得授权，并核实存储、模型、插件及日志的数据处理地域。

**不要提交** `.env`、`.data/`、证书、邀请码、原件、签名下载链接或客户数据。公开 GitHub Pages 只部署演示构建目录。需要提供真实生成服务时，按[中国大陆部署指南](DEPLOY-CN.md)准备独立的服务端和私有对象存储。

## 技术实现

- **前端**使用 React、TypeScript 和 Vite。详情页每 2 秒刷新正在生成的任务，页面隐藏或任务结束后暂停。正文使用 react-markdown 和 GFM 渲染。
- **服务端**使用 Node.js、SQLite 和 Drizzle。原件与项目表分开存储，本地使用 Miniflare 模拟 R2，境内部署方案使用腾讯云 COS 私有桶。
- **生成链路**通过服务端 fetch 读取 ADP 的 SSE 流。文件下载签名绑定项目和过期时间，有效期 10 分钟。最终 Markdown 入库后，由 docx 生成原生 Word 文档。

| 入口 | 用途 |
| --- | --- |
| [项目与存储说明](STORAGE.md) | 数据结构、账号隔离、API 和旧库迁移 |
| [ADP 调用](server/adp.mjs) · [任务处理](server/projects.mjs) | 资料收集、会话复用、流式解析、超时与重试 |
| [Word 导出](shared/document.mjs) | 封面、标题、表格、分页与审核清单 |
| [演示构建](scripts/build-demo.mjs) · [发布流程](.github/workflows/preview.yml) | 从公开示例构建静态页面和两份示例 Word，推送到 main 后更新 Pages |

## 验证与构建

```bash
npm test              # 模拟 ADP，验证权限、签名、存储、生成和 Word 导出
npm run build         # 构建完整工作台前端
npm start             # 由 Node.js 同时提供网页和 API
```

如只想本地查看公开演示，运行 `npm run build:demo`，再运行 `npm run preview:demo`，访问终端打印的地址即可。
