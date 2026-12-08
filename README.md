# taskhub · 任务与物料工作台

这是对 `/mnt/nas/task_server` 下旧系统的重写，替代旧版 Flask 上传审核服务（`app.py`）和 `material-graph`。日常工作覆盖场景设计、任务、审核、发布、物料、采购和采集领取。

**2026-11-24 起正式上线，地址 http://192.168.50.97:8750**（沿用旧系统端口）。旧的 `material-graph-api` / `material-graph-worker` 服务已停用（disable），代码和数据库原样保留；切换前的最终备份在 `/mnt/nas/task_server/taskhub-data/backups/material-graph-final-*.dump`。

**手机物料拍照**：同一局域网打开 http://192.168.50.97:8750/material-photos（或在采购页点「物料拍照」），无需登录。按场景区或名称／编号／规格查找物料，点「拍照上传」，预览后可取消、重拍或确认。确认后照片追加到物料详情的「实物照片」，不新增采购记录。

**手机登记箱号**：在「物料拍照」页搜索物料，点该条的「登记箱号」或已显示的箱号，选择后保存。每条物料保存登记时的周次和箱号。以北京时间 2026-11-30 为第 0 周起点，每周一更新。选择箱号时可看到本周同箱物料，旧周次的箱号继续显示。拍照入库可选择是否需要估计 pose，新物料默认不需要估计，选箱号或以后登记箱号时自动设为需要估计。默认箱号为  A1–A5、B1、C1、C2。增加箱号时，在 station0 的 `~/.local/share/taskhub/taskhub.env` 设置逗号分隔的完整 `TASKHUB_STORAGE_BOXES` 列表，然后重启 `taskhub` 用户服务。

**手机登记新物料**：在[物料拍照页](http://192.168.50.97:8750/material-photos)点「新增物料」，可选择归属场景区；在某个场景区新增时会预选该区。拍照页默认显示全部物料，可筛选有链接或无链接。点击名称或缩略图进入详情，详情中的照片可查看完整大图。返回拍照页会保留搜索和筛选。新增时只需填写名称并拍照，购买链接选填。登记后可在归属场景区查找，未指定场景区的登记出现在「其他」。点现有名称旁的铅笔可修改名称和归属场景区。

**手机拆分组合物料**：在原条目上点「拆分组合」，至少添加两个子条目，各填写名称并拍照。保存后原条目保留，子条目可搜索。原条目点击「为子条目分箱」，给需要分箱的子条目选择箱号后保存，留空的子条目保留原登记。

**采购行内编辑**：状态栏显示是否有购买链接和实物照片。右侧可以分别保存购买链接和物料备注、确认上传实物照片、记录采购或变更采购状态。清空并确认会移除当前链接，其他链接保留；采购显示仍根据有效采购记录及复用、不适用标记计算。

回退办法（仅在新系统出问题时）：

```bash
systemctl --user stop taskhub
systemctl --user enable --now material-graph-api material-graph-worker
```

注意：回退后，切换之后在新系统里录入的数据不会出现在旧系统中。8765 采集后台通过 `/api/v1/*` 兼容接口读取任务和物料，它的写请求带 `Origin: http://192.168.50.97:8750`，已加入 `TASKHUB_ALLOWED_ORIGINS`。

- **前端**：React 19、TypeScript、Tailwind CSS 4、Radix UI。没有使用现成的组件库主题，设计规范统一写在 `frontend/src/index.css` 和 `frontend/src/ui/`。
- **后端**：FastAPI、SQLAlchemy 2、PostgreSQL 17、Alembic。只有一个进程，不需要 worker。
- **实时同步**：浏览器和服务端之间保持一条 SSE 连接（`/api/events`），数据有改动时服务端推送通知。旧系统每个页面每 2 秒轮询一次，这里不再这样做。

## 目录

```
backend/taskhub/
  models.py            数据表（全部集中在这里）
  enums.py             物料分类（日常品类）、结构类型、任务状态
  services/            业务逻辑：tasks / task_writes / reviews / materials / coverage / purchasing / workbook / files / ai
  api/                 HTTP 接口；compat_v1.py 是给 8765 采集后端用的旧接口
  legacy_import.py     从旧 material-graph 数据库整体迁移，附带对账报告
backend/migrations/    Alembic 数据库迁移
backend/tests/         pytest（连 PostgreSQL 实测）
frontend/src/          页面在 pages/，公共组件在 ui/，外框在 shell/
ops/taskhub            运维脚本：安装、部署、备份、迁移
```

## 运行与运维（station0）

| 内容 | 位置 |
|---|---|
| 代码（git） | `/mnt/nas/task_server/taskhub` |
| 照片和视频 | `/mnt/nas/task_server/taskhub-data/files` |
| 每日备份 | `/mnt/nas/task_server/taskhub-data/backups`（每天 03:30 自动执行，保留 30 天） |
| 运行环境 | `~/.local/share/taskhub`，放在本地盘：PostgreSQL 17 和 Node 22（conda-forge）、Python 3.13 venv、数据库 |
| 私有配置 | `~/.local/share/taskhub/taskhub.env`，权限 0600，不放在 NAS 上，GLM 密钥写在这里 |
| 服务 | systemd 用户服务：`taskhub-db`、`taskhub`、`taskhub-backup.timer` |

```bash
cd /mnt/nas/task_server/taskhub
ops/taskhub setup     # 首次安装运行环境和数据库
ops/taskhub deploy    # 构建前端、升级数据库、重启服务，最后做健康检查
ops/taskhub status
ops/taskhub logs
ops/taskhub backup
```

**发布新版本**：开发机 `git push` 到 `station0_vpn:/mnt/nas/task_server/taskhub`（远端设置了 `receive.denyCurrentBranch=updateInstead`，推送后工作区会自动更新），然后在 station0 上执行 `ops/taskhub deploy`。

## 和旧系统相比改了什么

**数据模型**
- 任务只用一个状态：草稿 → 待审核（可转待定）→ 待发布 → 已发布，或已退回。旧系统把 state、review_state、publication_state、collection_status 四个字段叠在一起，现在合并成这一个。
- **采购需求改为实时计算。** 由已发布的任务推出需要多少，只记录真实发生的事实（采购记录、手工补购）。发布、撤回、编辑任务时，不会再留下作废的需求记录。
  - 计算规则（用户已确认）：物料在同区不同任务之间、跨区之间都可以复用，需要量取所有已发布单个任务中一次用到的最大数量（组合任务算一个任务，成员用量相加）；再减去已经买到的数量。
- 每个任务和物料除了 UUID，还有一个短编号（T0123、M0456），方便口头沟通。旧的 UUID 全部保留，旧链接、已导出的表格、8765 采集后端都能继续用。
- 物料备注里的导入说明单独存放在「导入来源记录」，不再和人写的备注混在一起。
- 审计、幂等键、任务历史分别用专门的表存储。旧系统把这些都塞在 `audit_events` 一张表里。

**流程和界面**
- 首页是概览页：显示任务流转、各场景区进度，以及待处理的事项。
- 任务列表只有一个，所有状态都在这里看和筛选。可以批量发布、撤回或领取。
- 任务编辑改成整页，不再是弹窗。物料可以边输入边搜索，找不到时直接新建；新建物料时会实时列出相似的已有物料。
- 连续审核改成全屏工作区：左边看步骤，右边逐个物料选 pose，底部做决定，支持键盘快捷键（A 通过、R 退回、H 待定、1-5 评分）。pose 尚未设置的物料必须明确选择，系统不会替审核员默认填写。
- 「物料待处理」页面集中处理两类事：待确认的新物料，以及疑似重复的物料（可合并，或标记「不是同一款」）。
- Excel 采购表的状态列改成下拉选择（已采购 / 不适用 / 复用已有），不再用含义不直观的 0/1/空白。
- ⌘K 可以全局搜索任务、物料和场景。

**保留的已确认规则**
- 物料按日常品类分类（食品饮料、厨房餐具、文具办公…），旧的 12 类保留在 legacy_category 可追溯；审核员必须登录，领取后独占 1 小时；只有通过时才能评分；退回必须填写原因。
- 已通过的任务修改后仍保持通过，但已发布的会退回到待发布。
- 组合任务：成员直接归入组合，不复制；组合作为一个整体发布和领取。
- 英文可以留空，提交时由 GLM 自动补译。

## 开发

```bash
cd backend && uv pip install -e '.[dev]' && pytest          # 需要一个可写的 PostgreSQL（见 tests/conftest.py）
cd frontend && npm install && npm run dev                    # 把 /api 代理到 TASKHUB_API（默认 127.0.0.1:8761）
```

## 3D Mesh 资产与精修审核工作台（原 8752 并入 8750）

- **统一入口**：`/meshes`（Mesh 资产总览与精修轮次选择）与 `/meshes/:captureId`（WebGL2 OBJ/MTL/贴图/STL 预览、URDF 正向运动学关节滑块与零位核对、主资产批准/历史备份回滚、Codex/Gemini 返工及活动关节视频抽帧）。
- **物料双向联动**：PostgreSQL `materials.mesh_path`（`/mnt/nas/mesh/<obj>`，保持 `/api/v1/materials/{id}` 与 8765 采集后台兼容）直连查询 + `/api/events` SSE 实时同步；物料详情页列出主资产、全部历史备份与全部未入库候选版本（`refine_*` 精修轮次、返工快照、`final_*` 原始扫描重建），支持一键深链查看或直接设为主资产。
- **8752 兼容跳转**：`ops/redirect_8752.py` 在 `0.0.0.0:8752` 提供兼容跳转，将旧 `:8752/#<obj>` / `/?obj=<obj>` 自动导向 `:8750/meshes/<obj>`。
- **代码仓库**：统一在 `git@github.com:RowanDVega/Material-Master.git` 维护；在 station0 拉取更新后执行 `ops/taskhub deploy` 构建前端并重启服务。
