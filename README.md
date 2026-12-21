# Agent Crucible

面向 Agent 能力的 Python 实验仓库：用 benchmark 做可复现评测，用强化学习优化策略，用独立验证集决定是否保留每轮候选策略。

## 本地运行

Python 3.11+，示例只用标准库，无需模型、GPU 或 API Key。

```sh
python -m crucible.rsi
python -m unittest discover -s tests -v
```

- `crucible/benchmark.py`：合成序列处理任务、训练/验证/测试划分、精确匹配评分。
- `crucible/rl.py`：用上下文 bandit 学习选择预定义的处理动作。
- `crucible/rsi.py`：在固定轮数内生成候选策略，仅在验证集得分严格改善时替换基线，最终在测试集比较。

这是用于验证评测、训练和迭代接口的离线原型。迭代只更新玩具策略表，不改源码、不改评测器、不自动部署。示例不测试真实 LLM、工具执行或跨任务泛化。
