# Render + Neon 部署清单

## 1. 代码里已经完成的生产配置

- 后端通过 `DATABASE_URL` 自动切换数据库：
  - 未配置 `DATABASE_URL`：本地 SQLite，适合联调。
  - 配置 `DATABASE_URL`：PostgreSQL，使用连接池管理查询。
- 表结构在服务启动时自动创建：邀请码、领取流水、后台会话、审计日志。
- 领取逻辑在事务 + `FOR UPDATE` 锁内执行，保证并发下不会重复发卡。
- 接口、静态访客页、后台页都在同一套 Node 服务下；前端分离部署时只需修改 `API_BASE`。

## 2. 准备 Neon PostgreSQL

1. 登录 Neon 控制台，新建一个 Project。
2. 数据库名建议填 `relay`；地区选离访问用户较近的区域。
3. 复制 Connection string，格式类似：

   ```text
   postgresql://user:password@ep-xxx-pooler.neon.tech/relay?sslmode=require
   ```

4. 这份连接串只填到后端环境变量，不要提交进仓库。
5. 首次启动后端时，代码会自动创建 `codes`、`claims`、`sessions`、`audit_logs` 四张表，不需要手动执行建表 SQL。

## 3. 准备 Render Node 后端服务

在 Render 控制台新建 **Node Web Service**，仓库选择 `KL-Hash/xiaodou-code-relay`，分支 `main`。

基础配置建议：

| 配置项 | 值 |
|---|---|
| Root Directory | `/`（仓库根目录） |
| Build Command | `npm install` |
| Start Command | `node server/app.js` |
| Node Version | 22 或以上 |

环境变量：

| 变量 | 填写说明 |
|---|---|
| `NODE_ENV` | `production` |
| `ADMIN_PASSWORD` | 高强度随机后台口令，不要使用示例值 |
| `CORS_ORIGIN` | GitHub Pages 前端域名，例如 `https://kl-hash.github.io`；同源部署可填后端域名 |
| `DATABASE_URL` | Neon 复制来的完整 PostgreSQL 连接串 |
| `DB_PATH` | 生产环境不填写；它只给本地 SQLite 使用 |

Render 分配 HTTPS 域名后，先访问健康检查：

```text
https://你的服务域名/api/health
```

正常返回应包含 `ok: true` 和 `summary` 统计对象。

## 4. 对接 GitHub Pages 前端

仓库中 `production-public/index.html` 和 `production-public/admin.html` 是 API 模式页面。后端域名确认后：

1. 打开 `production-public/index.html`，找到：

   ```js
   const API_BASE = '';
   ```

2. 改成后端绝对地址，例如：

   ```js
   const API_BASE = 'https://relay-api.onrender.com';
   ```

3. `admin.html` 做同样修改。
4. 将这两个页面发布到 GitHub Pages。若后端还没上线，先保留当前线上静态演示版，不要提前替换，避免页面调用不到接口。

## 5. 上线验收步骤

在浏览器或接口工具中依次检查：

1. `GET /api/health`：返回 200，并能读到数据库统计。
2. `POST /api/admin/login`：用 `ADMIN_PASSWORD` 登录，拿到后台 token。
3. `POST /api/admin/codes/add`：批量添加几个测试码。
4. `GET /api/codes`：确认待领码出现在列表。
5. `POST /api/claim`：领取测试码；再次用相同 `requestKey` 请求，应返回上次结果而不是新码。
6. `POST /api/return`：回填一个新码；重复提交相同码应返回 409。
7. 后台列表能看到领取时间、状态和备注；审计日志由后端记录。

## 6. 生产注意事项

- Render 免费实例可能在空闲后休眠；正式对外服务前评估付费实例或其他 Node 托管平台。
- Neon 数据库开启平台备份或定时导出；定期验证备份可以恢复。
- 生产环境不要长期使用 `CORS_ORIGIN=*`；应限定为真实前端域名。
- 后台口令只放在后端环境变量，不要写进前端 HTML。
- 前端不展示其他用户标识明文；服务端当前只保存哈希后的用户标识。
- 上线前确认目标 AI 产品的平台规则是否允许公开邀请码接力传播。

## 7. 本地运行对照

```bash
# SQLite 联调（不填写 DATABASE_URL）
PORT=8090 ADMIN_PASSWORD=change-me node server/app.js

# 切换 Postgres 时只需要提供连接串
DATABASE_URL='postgresql://user:password@host:5432/relay?sslmode=require' \
ADMIN_PASSWORD=change-me \
NODE_ENV=production \
node server/app.js
```
