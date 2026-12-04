# 三线 Agent 合作手册

面向 DSH、Codex、Claude Code 等能执行 shell 的 Agent。  
短契约见 `AGENTS.md`；本文是可执行细节。

## 1. 系统模型

```text
Task            任务，不再直接存日期
ScheduleBlock   任务在某天某几节课的排期
CourseSession   一次具体的课（不是课程系列，也不是任务）
Zone            分区/项目
```

- 任务没有日程块 = 待安排；
- 一个任务可以有多个日程块；
- 课程每次课独立；改一次课不影响其他周；
- 课程的增删改批量操作由 Agent 负责；
- 工具的 UI 不内置 Excel/截图导入，也不内置新建课程。

日期使用 `YYYY-MM-DD`。课节 1–12：

```text
1–4   上午
5–8   下午
9–12  晚上
```

DDL 不存储，自动取该任务最后一个日程块的日期。

## 2. 访问

```bash
cd gantt-v1
export GANTT_URL="https://sanchine.xyz"
export GANTT_TOKEN="gantt_..."
```

CLI 会自动加载项目根目录 `.env`。token 只能访问自己的 workspace。  
绝不打印/提交 token、cookie、密码或 `.env`。

## 3. 每次工作的固定顺序

```bash
node agent/gantt.mjs state
node agent/gantt.mjs validate
node agent/gantt.mjs projects
node agent/gantt.mjs tasks --todo
node agent/gantt.mjs backlog
```

写操作：

1. 先用 `--dry-run --json`；
2. 向用户说明改了什么；
3. 用户明确同意后再写；
4. 一次只做一个变更；
5. 汇报新 revision + id。

冲突：

- HTTP 409 / CLI exit 3：停止，重新 `state`，不要 force；
- 401/exit 2：token 失效，请用户重新生成；
- validate/exit 4：停止，不要删数据“修复”。

## 4. 任务与日程

```bash
# 新建未安排任务
node agent/gantt.mjs add-task --project 英语四级 --title "听力一套" --note "真题"

# 安排到某天某几节
node agent/gantt.mjs schedule --id <id> --date 2026-12-08 --period 9-10

# 取消全部日程，回到待安排
node agent/gantt.mjs unschedule --id <id>

# 换项目（日程块不变）
node agent/gantt.mjs update-task --id <id> --project 英语六级

# 完成
node agent/gantt.mjs done --id <id>

# 列出
node agent/gantt.mjs tasks --project 英语四级 --from 2026-12-01 --to 2026-12-31
node agent/gantt.mjs tasks --todo --json
node agent/gantt.mjs backlog
```

删除必须用户明确要求，并先 `--dry-run`：

```bash
node agent/gantt.mjs delete-task --id <id> --yes
node agent/gantt.mjs delete-project --id <id> --yes
```

`delete-project` 会连同其下任务和日程块一起删除，不做“移到其他”。

## 5. 课程导入

### 5.1 输入

来源可以是：

- 教务系统导出的 Excel；
- 用户提供的课程表截图；
- 用户手动整理的文本；
- 学校网页的只读 HTML。

Agent 负责：

1. 读取/OCR/解析；
2. 识别课程名、教师、地点、日期、起止课节；
3. 处理同一门课不同周、单双周、调课、停课；
4. 转换为下面的 JSON；
5. 先 dry-run，让用户核对；
6. 确认后写入。

不要自动登录保存用户密码。不要猜测缺字段；不确定就标注并询问。

### 5.2 JSON

```json
{
  "sessions": [
    {
      "name": "局部解剖学",
      "teacher": "张老师",
      "location": "A301",
      "note": "",
      "date": "2026-12-08",
      "startPeriod": 1,
      "endPeriod": 2
    }
  ]
}
```

每一行是一次具体课程。  
同一天同一门课如果连堂，合并成一个 `startPeriod`–`endPeriod` 连续的块。  
不同周同一门课必须拆成不同日期。

### 5.3 导入

```bash
# 先看 diff
node agent/gantt.mjs import-courses --file semester.json \
  --from 2026-09-01 --to 2027-01-15 --mode replace-range --dry-run

# 确认后写入
node agent/gantt.mjs import-courses --file semester.json \
  --from 2026-09-01 --to 2027-01-15 --mode replace-range
```

模式：

- `replace-range`：删除范围内旧课程，再写入文件中的课程；范围外不动；
- `upsert`：按 id 更新/新增，适合单次调课。

批量接口：

```http
POST /api/course-sessions/bulk
Authorization: Bearer <token>
Content-Type: application/json

{
  "baseRevision": 123,
  "mode": "replace-range",
  "from": "2026-09-01",
  "to": "2027-01-15",
  "dryRun": true,
  "sessions": [...]
}
```

返回 `added / updated / removed / sessions`。写入是原子的。  
每次课程导入前必须备份/记录 revision；失败不要重试覆盖。

### 5.4 核对清单

- 日期是否是“本学期的实际日期”，不是“第几周”；
- 起止课节是否连续、是否跨午休；
- 教师/地点是否为空或窜行；
- 是否有单双周、停课、调课；
- 同一天同一门课是否重复；
- 是否把课程误当成任务。

## 6. 查询

```bash
node agent/gantt.mjs today
node agent/gantt.mjs today --date 2026-12-08 --json
node agent/gantt.mjs week --date 2026-12-08 --json
```

只读 widget API（GET，不写）：

```http
GET /api/widget/today?date=2026-12-08
GET /api/widget/week?date=2026-12-08
Authorization: Bearer <token>
```

返回当天/周的课程、日程任务、待安排数量与最近待安排。  
widget 只读；修改仍走 CLI/API。

## 7. 视图与限制

- Agent 不改周/双周/月、滚动、隐藏分区等浏览器视图；
- Agent 不直接改 `data/state.json`、`app.db`、服务器配置；
- Agent 不运行部署/数据库管理命令；
- Agent 不创建用户/workspace；
- Agent 不创建课程系列；只创建具体 `CourseSession`；
- Agent 不自动发布/删除生产数据；删除必须人工确认。

## 8. 迁移说明

v1 → v2 的默认清理策略：

- `endDate < 2026-12-01` 的任务丢弃；
- 其余旧任务保留，但所有旧日程块移除，进入待安排；
- 旧课程不迁移。

服务端使用 `GANTT_LEGACY_CUTOFF` / `GANTT_LEGACY_UNSCHEDULE` 可覆盖。  
迁移前必须备份 `app.db`。

## 9. 推荐 Agent 工作流

```text
1. state + validate
2. today/week/backlog
3. 提出方案
4. dry-run
5. 用户确认
6. 写入
7. 汇报 revision
```

对课程导入，dry-run 结果必须逐条给用户核对，不要直接覆盖整学期。
