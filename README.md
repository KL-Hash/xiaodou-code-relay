# 邀请码接力池

多人共享的邀请码接力站点示例：前端读取后端码池，服务端统一处理领取、回填、后台管理、幂等防重复和审计记录。

## 目录

```text
code-relay-site/
├── server/
│   ├── app.js                 # HTTP 服务、API 路由、限流、CORS、静态页面
│   ├── config.js              # 环境变量与 SQLite/Postgres 切换配置
│   ├── db.js                  # 数据库适配入口
│   ├── db-sqlite.js           # 本地 SQLite 实现
│   └── db-postgres.js         # PostgreSQL 连接池与事务实现
├── production-public/
│   ├── index.html             # API 模式访客页
│   └── admin.html             # API 模式后台管理页
├── static-pages/              # 已上线 GitHub Pages 的纯静态 localStorage 演示版
├── public/                    # 早期前端草稿，保留参考
├── data/                      # 本地 SQLite 数据库文件（不提交）
├── DEPLOYMENT.md              # Render + Neon 部署步骤与验收清单
└── .env.example               # 环境变量示例
```

## 本地运行

```bash
cd code-relay-site
PORT=8090 ADMIN_PASSWORD=change-me node server/app.js
```

- 访客页：http://127.0.0.1:8090/
- 后台页：http://127.0.0.1:8090/admin.html
- 健康检查：http://127.0.0.1:8090/api/health

不填写 `DATABASE_URL` 时使用本地 SQLite；填写 PostgreSQL 连接串后自动切换到 Postgres。

## API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 服务健康检查与数据库统计 |
| GET | `/api/overview` | 码池概览统计 |
| GET | `/api/codes` | 待领码列表 |
| POST | `/api/claim` | 领取一个待领码；请求键保证幂等，事务锁防止并发重码 |
| POST | `/api/return` | 回填新码到待领池；校验格式与重复项 |
| POST | `/api/admin/login` | 后台口令登录，返回会话 token |
| GET | `/api/admin/codes` | 后台全量码池列表 |
| POST | `/api/admin/codes/add` | 批量添加邀请码 |
| POST | `/api/admin/codes/:id/remove` | 下架/失效指定码 |

## 已实现的并发与防重复设计

- `pending → claimed` 的领取使用事务和行锁：只有仍处于待领状态的码才能被占用。
- 每次领取携带唯一 `requestKey`；重复点击、网络重试会返回上次结果，不会重复发卡。
- 回填码校验格式和唯一性，重复码不会再次入池。
- 后台会话有过期时间；关键操作写入审计日志。

## 生产部署要点

后端可部署到 Render、Railway、Fly.io 等外部 Node 托管平台；持久化数据库推荐 Neon PostgreSQL。前端静态页面可继续放在 GitHub Pages。详细步骤见 `DEPLOYMENT.md`。

重要边界：本沙箱不能为自定义 Node 应用生成公网入站域名。后端共享池必须部署到外部托管平台后，手机和其他外部网络才能访问。

上线前还需确认目标 AI 产品的平台规则是否允许公开邀请码接力传播。
