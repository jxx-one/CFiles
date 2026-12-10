# 云窝窝（yunwowo）

> ☁️🐰 一个软乎乎的私人云网盘，自研系统看家，公开目录是窝边的小分享篮。

云窝窝（仓库名 `yunwowo`，早期叫 CFiles）是一个部署在 Cloudflare Workers 上的轻量级网盘：Hono 后端 + Vue 3 / Element Plus 前端 + R2 文件存储 + D1 元数据。前端页面、后端 API、文件直链和 WebDAV 都由同一个 Worker 提供，目标是在 **Cloudflare Free 套餐**内完整可用。

## 文档导航

- **[说明文档.md](说明文档.md)**：项目是做什么的、核心功能怎么实现、代码结构、二次开发指南。
- **[部署文档.md](部署文档.md)**：从零部署到 Cloudflare 的完整步骤、手动部署、WebDAV 挂载、故障排查。
- 本 README 是项目原始说明，包含快速上手和脚本用法速览。

主要功能：

- 文件/文件夹管理（含勾选后批量下载 / 批量移动 / 批量删除）、搜索、公开目录、自然路径直链（`https://域名/目录/文件.pdf`）
- 目录说明：后台按目录维护 Markdown，可选顶部 / 底部 / 进入目录弹窗三种位置（每个位置一条，可继承到子目录），不占用文件列表
- 预签名直传 + 分片上传，大文件不经过 Worker 中转
- WebDAV 只读/读写挂载（管理员专用）
- 管理员后台：仪表盘（分享/登录/下载统计）、分享记录、公开目录、站点设置、WebDAV 帮助、系统信息
- GitHub Actions 自动检查与部署，敏感信息全部走 GitHub Secrets

---

## 一、准备工作（全部在 Cloudflare Free 套餐内）

开始前需要：

1. 一个 Cloudflare 账号，并已开通 Workers 和 R2。R2 即使只用免费额度，开通时也通常需要绑定付款方式。
2. 一个 GitHub 仓库（本项目的代码）。
3. 本地安装 Node.js 22（与 CI 一致）。
4. 一个域名（可选）。没有自定义域名也能先用 `*.workers.dev` 地址。

Free 套餐的主要限制见文末「八、Free 套餐限制」，部署前请先确认容量和请求量够用。

---

## 二、创建 Cloudflare 资源

以下操作都在 [Cloudflare 控制台](https://dash.cloudflare.com/) 完成。

### 1. 创建 R2 桶

1. 左侧进入 **R2 Object Storage**。
2. 点击 **Create bucket**。
3. 桶名填一个全局唯一的名称，例如 `cfiles-prod`。
4. 位置选择默认（或离你较近的区域），其余保持默认，创建。

记下桶名，后面要填到 GitHub Secret `R2_BUCKET_NAME`。**桶名不要写进仓库文件。**

### 2. 创建 D1 数据库

1. 左侧进入 **Workers & Pages → D1 SQL Database**。
2. 点击 **Create database**，名称填 `cfiles`（名称本身不敏感，但 ID 要保密）。
3. 创建后复制 **Database ID**（一串 UUID，例如 `11111111-2222-3333-4444-555555555555`）。

这个 ID 要填到 GitHub Secret `CFILES_D1_DATABASE_ID`。数据表不需要手动建，部署工作流会自动执行 `migrations/` 下的迁移。

### 3. 创建 R2 S3 API 密钥

预签名直传需要 S3 兼容密钥：

1. 进入 **R2 Object Storage → Manage R2 API Tokens**。
2. 点击 **Create API token**。
3. 权限选择 **Object Read & Write**。
4. 如果只想授权单个桶，在 Bucket 范围里选中刚创建的桶。
5. 创建后立即复制 **Access Key ID** 和 **Secret Access Key**（Secret 只显示一次，关闭页面后无法再查看）。

分别填入 GitHub Secrets：`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`。

> 注意：这是 R2 的 S3 API 密钥，只用于 Worker 生成预签名上传 URL，**不能修改桶级配置（例如 CORS）**。桶 CORS 由下一步的 Cloudflare API Token 设置，因此这里的权限保持 **Object Read & Write** 即可，不需要任何管理员权限。

### 4. 创建 Cloudflare API Token（给 Wrangler 部署、D1 迁移和 R2 CORS 用）

1. 右上角头像 → **My Profile → API Tokens → Create Token**。
2. 选择 **Create Custom Token**，权限至少包含：
   - Account → **Workers Scripts** → Edit
   - Account → **D1** → Edit
   - Account → **Workers R2 Storage** → Edit
3. Account Resources 选择你的账号。
4. 创建后复制 Token，填入 GitHub Secret `CLOUDFLARE_API_TOKEN`。

R2 桶 CORS 也通过这个 Cloudflare API Token 设置（依赖 **Workers R2 Storage: Edit** 权限），不会使用上面的 R2 S3 密钥。

同时记下 **Account ID**（控制台右侧栏或 Workers 概览页可见），填入 `CLOUDFLARE_ACCOUNT_ID`。R2 的 S3 地址也使用同一个 Account ID，不需要额外配置。

### 5. 确定公开访问地址

首次部署前可以先用默认地址：

```
https://cfiles.<你的-workers-子域>.workers.dev
```

如果使用自定义域名，建议先按「五、自定义域名」绑定，再把最终地址填入 `CFILES_PUBLIC_ORIGIN`。这个值用于：

- 设置 R2 桶 CORS，允许浏览器从该来源直传
- 生成站内绝对链接

格式是完整的 `https://` 地址，**末尾不要加斜杠**。一般只填一个正式地址；脚本也支持逗号分隔多个来源，但多个来源仅建议用于 CORS 调试。

---

## 三、配置 GitHub Secrets

进入 GitHub 仓库 **Settings → Secrets and variables → Actions → Repository secrets**，逐项添加：

| Secret 名称 | 用途 | 从哪里获取 |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | Wrangler 部署、D1 迁移、写入 Worker Secrets、设置 R2 CORS | Cloudflare 控制台 → My Profile → API Tokens |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare 账号 ID，Wrangler 和 R2 都要用 | 控制台右侧栏 / Workers 概览页 |
| `CFILES_D1_DATABASE_ID` | D1 数据库 ID，部署时注入 `wrangler.deploy.jsonc` | D1 数据库详情页 |
| `CFILES_ADMIN_USERNAME` | 管理员账号（网页登录和 WebDAV 共用） | 自己设置，例如 `admin` |
| `CFILES_ADMIN_PASSWORD` | 管理员密码（网页登录和 WebDAV 共用） | 自己设置一个强密码 |
| `CFILES_SESSION_SECRET` | 管理员会话 Cookie 签名密钥 | 随机生成，至少 32 字节 |
| `CFILES_TOKEN_SECRET` | 自然路径 Token 链接签名密钥 | 随机生成，至少 32 字节 |
| `R2_ACCESS_KEY_ID` | R2 S3 Access Key，供 Worker 预签名上传（不用于 CORS） | R2 → Manage R2 API Tokens |
| `R2_SECRET_ACCESS_KEY` | R2 S3 Secret Key，供 Worker 预签名上传（不用于 CORS） | 创建 API Token 时显示一次 |
| `R2_BUCKET_NAME` | R2 桶名 | 第二步创建的桶名 |
| `CFILES_PUBLIC_ORIGIN` | 站点公开地址，用于 R2 CORS | 例如 `https://files.example.com` |

生成两个随机密钥（任选一条命令，本地执行后复制输出）：

```bash
# macOS / Linux / Git Bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

```powershell
# Windows PowerShell
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

两条命令含义相同，生成的是高强度随机字符串。`CFILES_SESSION_SECRET` 和 `CFILES_TOKEN_SECRET` 请分别生成，不要复用。

> 安全要求：以上所有值只放在 GitHub Secrets 中。仓库里的 `wrangler.jsonc` 只保留全 0 的 D1 ID 和 `cfiles` 桶名占位；真实值由部署脚本在 CI 中临时生成到 `wrangler.deploy.jsonc`，该文件不会提交。工作流不会打印任何 Secret 内容。

---

## 四、首次部署

1. 确认代码已推送到 GitHub 的 `main` 分支。
2. 打开仓库 **Actions → Deploy → Run workflow**（也可以直接向 `main` 推送一次提交触发）。
3. 工作流会依次执行：

   1. `npm ci`、类型检查、测试、前端构建
   2. `node scripts/prepare-wrangler.mjs`：把 `CFILES_D1_DATABASE_ID` 和 `R2_BUCKET_NAME` 注入 `wrangler.deploy.jsonc`
   3. `wrangler d1 migrations apply CFILES_DB --remote`：创建/更新 D1 表结构
   4. 第一次 `wrangler deploy`：创建 Worker
   5. 通过 stdin 写入 Worker Secrets：管理员账号/密码、会话密钥、Token 密钥、R2 账号/密钥/桶名、公开地址
   6. `node scripts/setup-r2-cors.mjs`：设置 R2 桶 CORS
   7. 第二次 `wrangler deploy`：让 Worker 读取全部新密钥

4. 工作流成功后，打开 `https://cfiles.<你的-workers-子域>.workers.dev`，用管理员账号和密码登录。

第一次部署成功前 Worker 还不存在，所以 `wrangler secret put` 必须放在第一次 `deploy` 之后，工作流已经按这个顺序处理。

如果部署失败，优先检查：

- `CLOUDFLARE_API_TOKEN` 是否有 Workers Scripts / D1 / R2 Storage 的 Edit 权限
- `CFILES_D1_DATABASE_ID` 是否是完整的 UUID
- `R2_BUCKET_NAME` 是否与控制台里的桶名完全一致
- `CFILES_PUBLIC_ORIGIN` 是否带 `https://` 且末尾没有斜杠

---

## 五、自定义域名

推荐使用自己的域名，直链和 WebDAV 地址会更稳定。

1. 先把域名接入 Cloudflare（NS 指向 Cloudflare）。
2. 进入 **Workers & Pages → cfiles → Settings → Domains & Routes**。
3. 点击 **Add → Custom domain**，填写例如 `files.example.com`。
4. Cloudflare 会自动创建 DNS 记录并签发证书，等待状态变为 Active。
5. 回到 GitHub，把 Secret `CFILES_PUBLIC_ORIGIN` 改为 `https://files.example.com`。
6. 重新运行一次 **Deploy** 工作流（或向 `main` 推送提交）。

第 6 步不能省：CORS 和站内绝对链接都依赖 `CFILES_PUBLIC_ORIGIN`，改了域名必须重新部署才会生效。

---

## 六、WebDAV 挂载

WebDAV 只允许管理员访问，用户名填管理员账号 `CFILES_ADMIN_USERNAME`，密码填 `CFILES_ADMIN_PASSWORD`，两者需与网页登录一致。

挂载地址：

```
https://你的域名/
```

### Windows 10 / 11

1. 打开「此电脑」。
2. 右键空白处 → **映射网络驱动器**。
3. 驱动器盘符任选，文件夹填 `https://你的域名/`。
4. 勾选 **使用其他凭据连接**，点击完成。
5. 用户名填管理员账号，密码填管理员密码。

也可以在命令提示符里直接挂载：

```bat
net use Z: https://你的域名/ /user:管理员账号 管理员密码
```

Windows 的 WebDAV 客户端默认把单文件限制在 50MB，建议改大（Free 套餐 Worker 单请求上限是 100MB）：

1. 打开注册表编辑器，定位到
   `HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Services\WebClient\Parameters`。
2. 把 `FileSizeLimitInBytes` 改为 `104857600`（100MB 的十进制字节数）。
3. 重启 **WebClient** 服务（`services.msc`），或重启电脑。

修改后 Windows 资源管理器能上传接近 100MB 的文件；超过 100MB 请改用网页端的分片上传。

### macOS

1. 打开 Finder。
2. 菜单栏 **前往 → 连接服务器**（快捷键 `⌘K`）。
3. 服务器地址填 `https://你的域名/`。
4. 选择 **注册用户**，用户名填管理员账号，密码填管理员密码。
5. 连接后会在 Finder 侧边栏出现，可像本地磁盘一样读写。

### 限制

WebDAV 客户端通常把整个文件放在一个请求里上传，因此受 Worker Free 套餐 **100MB 单请求体上限** 限制。大于 100MB 的文件请用网页端上传（网页端会自动使用 R2 预签名分片直传）。

---

## 七、本地开发

```bash
# 1. 安装依赖
npm install

# 2. 初始化本地 D1
npm run db:migrate:local

# 3. 准备本地环境变量
# macOS / Linux:
cp .dev.vars.example .dev.vars
# Windows:
copy .dev.vars.example .dev.vars

# 4. 先构建一次前端（wrangler dev 会从 dist 提供静态资源）
npm run build

# 5. 终端一：启动 Worker（API + 静态资源 + WebDAV），端口 8787
npm run dev:worker

# 6. 终端二：启动 Vite 开发服务器，端口 5173，自动代理 /api 到 8787
npm run dev
```

本地开发要点：

- `.dev.vars` 已被 `.gitignore` 忽略，里面是本地测试账号和密码，不要提交。
- 本地默认 **不配置 R2 S3 密钥**，上传会自动降级为 Worker 中转模式，使用 wrangler 本地模拟的 R2，不需要真实 Cloudflare 凭据。
- 如果要测试预签名直传，才需要在 `.dev.vars` 里填写 R2 相关变量；这会直接访问真实 R2，请谨慎操作。
- WebDAV 请直接访问 `http://127.0.0.1:8787/`，Vite 只代理 `/api`。
- 本地 D1 数据保存在 `.wrangler/` 目录，删除该目录即可重置。

---

## 八、Free 套餐限制

以下是 Cloudflare 官方免费额度的概览（以 Cloudflare 控制台和官网最新说明为准）：

| 项目 | Free 套餐限制 | 对本项目的影响 |
|---|---|---|
| Worker 单请求体 | **100MB** | WebDAV 和 Worker 中转上传不能超过 100MB；网页端大文件走 R2 分片直传 |
| Worker 请求数 | 每天 100,000 次 | 日常个人使用足够；大量小文件频繁请求要留意 |
| Worker CPU 时间 | 每次请求 10ms | 文件夹 zip 在浏览器端生成，避免 Worker CPU 超时 |
| R2 存储 | 10GB / 月 | 所有文件对象总量上限 |
| R2 Class A 操作 | 100 万次 / 月 | 写、删、列出等操作 |
| R2 Class B 操作 | 1,000 万次 / 月 | 读操作 |
| R2 出网流量 | 免费 | 下载不额外计费 |
| D1 存储 | 5GB | 文件元数据、上传会话、WebDAV 锁、站点设置 |
| D1 行读取 | 500 万行 / 天 | 目录列表、搜索等查询 |
| D1 行写入 | 10 万行 / 天 | 上传完成、重命名、移动等写操作 |

特别提醒：

- **WebDAV 单文件上限 100MB**，这是 Worker 请求体限制，不是 WebDAV 协议限制。
- 单文件最大 10GB，但受 R2 总存储 10GB 限制，实际可用空间要减去其他文件占用。
- 免费额度可能调整，部署前请查看 [Cloudflare Workers 定价](https://developers.cloudflare.com/workers/platform/pricing/)、[R2 定价](https://developers.cloudflare.com/r2/pricing/) 和 [D1 定价](https://developers.cloudflare.com/d1/platform/pricing/)。

### 8.1 为免费额度做的设计取舍

免费套餐真正卡住的不是前端体积，而是 **Worker 的 10ms CPU** 和 **100MB 请求体**，项目里对应的处理是固定的：

| 约束 | 项目里的做法 | 代码位置 |
|---|---|---|
| CPU 只有 10ms | 文件夹打包 zip **全部在浏览器端**用 `fflate` 流式完成，Worker 只发文件 | `src/client/lib/zip.ts` |
| CPU 只有 10ms | 目录列表只做一次分页查询，不在服务端做递归统计 | `src/worker/files/listing.ts` |
| 请求体 100MB | 网页端大文件走 R2 分片直传，只有分片数据经过浏览器到 R2 | `src/client/lib/chunks.ts` |
| 请求体 100MB | WebDAV 大文件在界面上明确提示改用网页端上传 | `src/client/views/WebDavView.vue` |
| R2 出网免费 | 预览和下载都直连 R2，不经过 Worker 中转 | `src/worker/files/raw.ts` |

前端体积不影响 Worker 包体（`dist/` 走 Workers Assets 静态资源），但为了首屏体验仍然做了两件事：

- Element Plus **按需注册**（`src/client/main.ts` 只注册用到的 15 个组件），不再全量引入。
- 视图**路由懒加载**，`echarts` / `katex` / `prismjs` 这些重依赖只跟随用到的页面加载。

结果：首屏 JS 从约 2.2MB 降到约 395KB（gzip 约 141KB）。

---

## 九、测试

```bash
# 类型检查（前端 + Worker）
npm run typecheck

# 全部测试：Worker → 前端 → 脚本
npm test

# 只跑某一类
npm run test:worker -- tests/worker/files.test.ts
npm run test:client -- tests/client/files.test.ts
npm run test:scripts -- tests/unit/scripts.test.ts
```

CI 配置在 `.github/workflows/ci.yml`：所有 PR 和非 `main` 分支推送都会跑类型检查、测试和构建。`main` 分支由 `.github/workflows/deploy.yml` 负责部署。

---

## 十、维护脚本

三个脚本都只从环境变量读取敏感值，导入时不会发起网络请求，也不会打印密钥。

### `scripts/prepare-wrangler.mjs`

把 `wrangler.jsonc` 里的占位值替换为真实值，生成 `wrangler.deploy.jsonc`，**不会修改原文件**。

```bash
CFILES_D1_DATABASE_ID=你的D1_ID R2_BUCKET_NAME=你的桶名 node scripts/prepare-wrangler.mjs
```

缺少任一变量会以退出码 1 结束并给出中文提示。生成的 `wrangler.deploy.jsonc` 只用于部署，不要提交到仓库。

### `scripts/setup-r2-cors.mjs`

设置 R2 桶 CORS：允许 `CFILES_PUBLIC_ORIGIN` 的 `PUT` / `GET` / `HEAD`，暴露 `ETag`，缓存 3600 秒。CORS 是桶级配置，脚本通过 Cloudflare REST API 执行，需要使用 `CLOUDFLARE_API_TOKEN`（**Workers R2 Storage: Edit** 权限），而不是 R2 S3 密钥。

```bash
CLOUDFLARE_ACCOUNT_ID=账号ID \
CLOUDFLARE_API_TOKEN=CloudflareAPI令牌 \
R2_BUCKET_NAME=桶名 \
CFILES_PUBLIC_ORIGIN=https://你的域名 \
node scripts/setup-r2-cors.mjs
```

### `scripts/cleanup-orphans.mjs`

对比 R2 `objects/` 下的对象和 D1 中 `files.r2_key` / `uploads.r2_key` 的引用，找出没有被任何记录引用的孤立对象。

```bash
# 默认 dry-run，只打印，不删除
node scripts/cleanup-orphans.mjs

# 确认后再真正删除
node scripts/cleanup-orphans.mjs --delete
```

运行前需要：

- 设置 `R2_ACCOUNT_ID`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`、`R2_BUCKET_NAME`
- wrangler 能访问远端 D1：设置 `CLOUDFLARE_API_TOKEN` 和 `CLOUDFLARE_ACCOUNT_ID`，或先执行 `npx wrangler login`
- 默认读取 `wrangler.deploy.jsonc`；如果文件不存在则读取 `wrangler.jsonc`。也可以用 `CFILES_WRANGLER_CONFIG` 指定配置文件
- 可用 `CFILES_D1_BINDING` 覆盖 D1 绑定名（默认 `CFILES_DB`）

---

## 十一、常见问题

**登录一直 401？**
确认 GitHub Secret `CFILES_ADMIN_USERNAME` 和 `CFILES_ADMIN_PASSWORD` 都已配置，并且部署工作流里「Upload Worker secrets」步骤成功执行。改了 Secret 后要重新跑部署。

**上传大文件时报 CORS 错误？**
检查 `CFILES_PUBLIC_ORIGIN` 是否与浏览器地址完全一致（协议、域名、端口都要一致），然后重新运行部署工作流，让 R2 CORS 和 Worker 配置同步更新。

**网页端能上传，WebDAV 传大文件失败？**
WebDAV 受 100MB 单请求限制，超过请用网页端分片上传。

**自定义域名后图片/直链地址不对？**
更新 `CFILES_PUBLIC_ORIGIN` 并重新部署。

**如何确认当前部署版本？**
管理员后台「系统信息」会显示 `CFILES_BUILD_COMMIT` 和 `CFILES_BUILD_TIME`，它们由部署工作流自动注入。

---

## 目录结构（部署相关）

```
.github/workflows/ci.yml        # PR / 非 main 分支检查
.github/workflows/deploy.yml    # main 分支自动部署
scripts/prepare-wrangler.mjs    # 生成 wrangler.deploy.jsonc
scripts/setup-r2-cors.mjs       # 设置 R2 CORS
scripts/cleanup-orphans.mjs     # 清理孤立对象（默认 dry-run）
wrangler.jsonc                  # 提交到仓库的本地模板（只含占位值）
wrangler.deploy.jsonc           # 部署时生成，不提交
.dev.vars.example               # 本地环境变量示例，复制为 .dev.vars
migrations/                     # D1 表结构迁移
```
