# 部署说明

## 1. 本地联调

```bash
cd code-relay-site
PORT=8090 ADMIN_PASSWORD=change-me node server/app.js
```

- 访客页：`http://127.0.0.1:8090/`
- 后台页：`http://127.0.0.1:8090/admin.html`
- 健康检查：`http://127.0.0.1:8090/api/health`

当前后端使用 Node 内置 `node:sqlite`，零 npm 依赖，适合本地联调和小规模演示。

## 2. 推荐生产架构

```text
GitHub Pages（静态前端 production-public/）
        │  HTTPS fetch
        ▼
Render / Railway / Fly.io（Node 后端 server/）
        │
        ▼
Neon / Supabase / Railway PostgreSQL（持久化共享数据库）
```

### 2.1 后端托管

1. 在 Render、Railway 或 Fly.io 新建 Node 服务，仓库选择 `KL-Hash/xiaodou-code-relay`。
2. 启动命令：`node server/app.js`。
3. 环境变量：
   - `ADMIN_PASSWORD`：高强度后台口令；不要使用默认 `admin123`。
   - `CORS_ORIGIN`：填 GitHub Pages 前端域名，例如 `https://kl-hash.github.io`。
   - `DB_PATH`：仅本地 SQLite 使用；迁移 PostgreSQL 后由数据库连接串替代。
4. 平台分配 HTTPS 域名后，把 `production-public/index.html` 和 `admin.html` 中的 `API_BASE` 改成后端绝对地址，例如 `https://relay-api.onrender.com`。

### 2.2 数据库

当前代码的 SQLite 表结构已经覆盖：邀请码、领取流水、后台会话、审计日志。

生产环境若使用免费 PaaS 的临时磁盘，SQLite 文件会在重启或重新部署后丢失。正式对外服务前建议：

1. 创建 Neon 或 Supabase PostgreSQL 实例。
2. 在 `server/db.js` 增加 PostgreSQL 连接层，保留现有接口签名：概览、待领列表、幂等领取、回填、后台加码、下架、会话和审计。
3. 领取仍需使用条件更新或事务保证原子性：只有 `status='pending'` 的码才能被改成 `claimed`。
4. 配置数据库定时备份或平台自动备份。

## 3. GitHub Pages 静态前端

仓库中 `static-pages/` 是已上线的纯静态 localStorage 演示版；`production-public/` 是对接后端 API 的新版本。

后端域名确认后：

1. 将 `production-public/index.html`、`admin.html` 发布到 Pages 分支或目录。
2. 修改前端 `API_BASE` 为后端域名。
3. 打开 Pages 链接，先访问 `/api/health` 对应的后端地址，确认接口可达。

## 4. 上线前检查

- [ ] 后台口令已替换为随机强口令，且没有提交到仓库。
- [ ] `CORS_ORIGIN` 限定为真实前端域名，生产环境不要长期使用 `*`。
- [ ] 数据库持久化、备份和恢复流程已验证。
- [ ] 领取限流、审计日志、会话过期正常。
- [ ] 已确认目标 AI 产品的用户规则允许公开邀请码接力传播。
- [ ] 前端不展示其他用户标识明文；服务端只存哈希后的用户标识。
