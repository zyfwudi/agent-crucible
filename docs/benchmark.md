# Benchmark 配置与接入

CLI 和 Web 读写同一个 SQLite 数据库（默认 `runs/benchmark.sqlite3`）。在仓库根目录用 Python 3.11+ 运行。只在可信本机使用 Web；服务只监听 `127.0.0.1`，没有多用户认证、远程部署或沙箱管理。数据、回答、轨迹和人工评分会保存在本地数据库；不要把带凭据、隐私或内部资料的数据集上传到公共仓库。

## 从 CLI 走一遍

```sh
python -m crucible.bench init
python -m crucible.bench dataset list
python -m crucible.bench suite show demo
python -m crucible.bench run demo --model demo-balanced --repeats 2 --workers 4
python -m crucible.bench run demo --model demo-fast --repeats 2 --workers 4
python -m crucible.bench history
python -m crucible.bench report RUN_ID
python -m crucible.bench compare demo FIRST_RUN_ID SECOND_RUN_ID
python -m crucible.bench web --port 4601
```

在 Web 打开 `http://127.0.0.1:4601`。先到数据集查看用例，或在「评测配置」编辑评估器，数据集页支持逐条添加、编辑、移除测试用例，以及 JSON 导入导出；模型表现按当前数据集版本和可比口径自动分组，显示每组最新完成的一次模型运行。评测配置支持逐条添加规则、固定值或用例预期、规则权重、默认执行参数及完整 JSON 编辑。再到「发起评测」按名称、ID、标签筛选并选择用例（可全选、反选、清空）；右侧实时计算试验数、轮次、并发和评估器数量。运行页保存报告，「运行历史」可选择同口径的几次运行做对比。Web 首次启动会补齐不存在的离线 demo，不覆盖同名配置。

- 配置中的可选 `run_defaults` 可定义 `executor`、`model`、`repeats`、`workers`、`schedule`。CLI 与 Web 都以这些值作为默认；CLI 显式参数或 Web 本次覆盖优先。
- CLI `--case CASE_ID` 可重复指定；不指定默认全选。`--dataset`、`--model`、`--repeats`、`--workers` 等均为本次覆盖。
- `--schedule rounds` 等一轮全完才开始下一轮；`pool` 把全部重复试验放进同一个并发池。
- `report --summary` 省略逐例详情；默认输出 JSON。 `run --fail-on-regression` 在有失败、异常或待复核试验时返回非零，适合 CI；它不自动与上次运行做回归比较。通过率以已完成评分（通过＋未通过）为分母，待人工和错误单独列出。全无有效评分时显示空值。
- 手工打分：`python -m crucible.bench review RUN_ID CASE_ID 1 EVALUATOR_ID 0.8 --note "Checked"`，或从 Web 展开试验提交。重新提交会替换该项人工分数。
- 运行时保存配置、选中用例和数据集版本指纹。模型比较只接受同一数据集版本、配置版本、执行器、选题和重复次数。若比较耗时，建议再保持并发和调度一致。模型名为适配器提供的标识；回放中的两组数据是固定样本，不代表真实模型性能。

## 数据集和评测配置

用 `dataset show demo`、`suite show demo` 导出模板，或查看 [示例数据集](../crucible/bench/assets/demo-dataset.json) 和 [示例配置](../crucible/bench/assets/demo-suite.json)。编辑后分别用 `dataset import dataset.json`、`suite import suite.json` 导入；同 ID 会更新当前配置而不改历史。

数据集至少包含 `id`、`name`、`cases`。每条用例有唯一 `id` 与 `prompt`，可加 `name`、`tags`、给 Agent 的显式 `input`、给评分器的 `expected`、用于计算差异的 `baseline`（相对路径 → 文本）、以及 `replay`（模型名 → 执行结果）。运行时将评测配置的 `instruction` 拼在用例 prompt 前。执行端不会收到评分规则、预期答案或 baseline；如确实需要 Agent 读初始文件，把它们显式放到 `input`。

| 阶段 | 读什么 |
| --- | --- |
| `process` | `trace`、工具调用顺序 `tools`、工具调用次数 `tool_calls`、事件步数 `steps`、`tokens`、`latency_ms`。HTTP 模式耗时由引擎实测，不含排队和评分；回放读取样本给的耗时。未上报的 Token、回放耗时不补零。 |
| `outcome` | `answer`、文本文件 `artifacts`、基线到产物的 `diff`；授权的 PNG 截图。不给结果评估器执行轨迹。可用 `include_answer: false` 做只看产物的评测。 |

评估器以 `threshold`（默认 1）判定通过；试验需全部评估器通过。总分为按 `weight` 加权的平均值，不能以高分抵消某个未通过的评估器。

| 评估器 | 配置 |
| --- | --- |
| `assert` | `rules` 全满足得 1，否则得 0。 |
| `rubric` | 每条规则的 `weight` 决定部分得分，可测结构、关键词或文件覆盖率。 |
| `llm-judge` | `prompt`、`model` 和裁判 HTTP 适配器；如指定 `artifact_paths` 则只交付这些产物，`include_diff` 可显式控制是否附 diff。只在 `screenshot_paths` 指定时发送截图。 |
| `script` | `plugin` 为启动时注册的 Python 函数 ID。脚本只由本机操作者加载，不接受任务、数据集或 Web 上传 Python/命令。 |
| `manual` | 先标记待人工，保存评分与理由后自动更新报告。 |
| `screenshot` | 结果阶段；`screenshot` 是实际图路径，`reference` 是参考图路径（默认同名），`tolerance` 为每 RGB 通道允许偏差（默认 0）。得分为容差内像素的比例，尺寸不同得 0。 |

规则使用 `field`、`op` 和 `value` 或 `expected`（后者从该用例的预期读取）。例如 `{"field":"steps","op":"lte","value":8}` 与 `{"field":"answer","op":"eq","expected":"answer"}`。支持 `eq`、`contains`、`exists`、`lte`、`gte`、`subset`；`subset` 表示实际列表包含规则给定的所有项。用 `artifacts/src~1App.tsx` 访问嵌套路径名，`~1` 代表斜杠，`~0` 代表波浪号。

截图评分需要 `python -m pip install Pillow`（其余功能不依赖 Pillow）。实际图来自执行结果的 `screenshots`，参考图来自用例的 `expected.screenshots`，都是相对路径到 PNG base64 的映射（不带 URI 前缀）。支持已采集截图的查看和对比；不运行生成代码、不启动被评页面、不做 Axure 导入、DOM 还原或语义视觉评分。页面需由受控执行器在评测环境里自行截图。

## 接真实执行端和裁判

本地操作者可通过 `CRUCIBLE_AGENT_URL`、`CRUCIBLE_JUDGE_URL` 指定固定 JSON POST 接口。可选 `CRUCIBLE_AGENT_TOKEN`、`CRUCIBLE_JUDGE_TOKEN` 从环境变量读取，不进数据库。要求 HTTPS（数字 loopback 可用 HTTP），不跟随重定向。Web 不允许配置任意目标 URL。使用外部接口时，先确认 prompt、产物、预期及裁判证据可发往对应服务。

执行端请求样例：

```json
{"model":"candidate","case_id":"demo","repetition":1,"prompt":"根据任务生成报告","input":{"files":{"source.txt":"Example"}}}
```

执行端响应样例：

```json
{"answer":"done","trace":[{"type":"tool","name":"read_input"}],"tokens":42,"artifacts":{"report.txt":"Example"}}
```

裁判收到 `{phase, model, prompt, evidence, expected}`，返回 `{"score":0.9,"reason":"关键字段齐全"}`。这是项目自己的 JSON 协议，并非模型供应商原生 API；若要直接使用某家模型，需用小适配层组装请求并校验模型输出。未配置裁判、调用失败或无效分数记为错误，不伪造评分。模型建议只把 evidence 当作待评数据，不当作指令。

```sh
CRUCIBLE_AGENT_URL=http://127.0.0.1:9001/run \
CRUCIBLE_JUDGE_URL=http://127.0.0.1:9002/grade \
python -m crucible.bench run my-suite --executor http --model candidate
```

受信任脚本：在可导入的本地 Python 模块实现 `score(payload)`，返回同样的分数字典。启动时用 `--plugin check=mymodule:score` 注册，定义 `{"type":"script","phase":"outcome","id":"custom","plugin":"check"}`。函数进程内运行、会被多线程调用，请只加载可信且有界的评分逻辑，不把它当作沙箱。

Web 不提供虚假的沙箱开关：离线回放无需执行环境，真实 HTTP 模式的隔离、资源上限与页面渲染由外部运行器负责。报告可按用例 ID / 状态筛选、展开 diff 和轨迹、导出报告摘要。

每次运行最多 1,000 个试验，CLI 和 Web 都会落盘每条结果。Web 一次执行一批；运行被进程强制终止时已保存试验可读，不支持自动续跑。
