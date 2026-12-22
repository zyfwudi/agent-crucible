# Agent Crucible

面向 Agent 能力的 Python 实验仓库：用 benchmark 做可复现评测，用强化学习优化策略，用独立验证集决定是否保留每轮候选策略。

## Benchmark：CLI + Web

Python 3.11+。本地演示不需要模型或 API Key。

```sh
python -m crucible.bench init
python -m crucible.bench run demo --model demo-balanced
python -m crucible.bench web --port 4601
```

打开 `http://127.0.0.1:4601`：逐条维护数据集、配置评估规则、设置默认执行参数、筛选用例、重复并发跑测、查看逐例轨迹和产物差异、做人工评分及当前数据集同口径模型对比。CLI 与 Web 共用 Python 引擎和 SQLite 历史。

过程评测看工具、步骤、耗时和 Token；结果评测看回答、文本产物、diff 和已有截图。支持断言、加权规则、LLM 裁判适配器、本地 Python 评分插件及人工复核。截图对比可选装 Pillow；不自动渲染页面。

[配置格式、CLI 命令与真实 Agent / 裁判接入](docs/benchmark.md)

## RL / RSI 离线实验

Python 3.11+，示例只用标准库，无需模型、GPU 或 API Key。

```sh
python -m crucible.rsi
python -m unittest discover -s tests -v
```

- `crucible/benchmark.py`：合成序列处理任务、训练/验证/测试划分、精确匹配评分。
- `crucible/rl.py`：用上下文 bandit 学习选择预定义的处理动作。
- `crucible/rsi.py`：在固定轮数内生成候选策略，仅在验证集得分严格改善时替换基线，最终在测试集比较。

这是用于验证评测、训练和迭代接口的离线原型。迭代只更新玩具策略表，不改源码、不改评测器、不自动部署。示例不测试真实 LLM、工具执行或跨任务泛化。
