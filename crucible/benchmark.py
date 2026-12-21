"""A small, deterministic benchmark for routing sequence operations."""

from collections.abc import Callable, Sequence
from dataclasses import dataclass

ACTIONS = ("keep", "reverse", "sort")
Observation = tuple[str, tuple[int, ...]]
Policy = Callable[[Observation], str]


@dataclass(frozen=True)
class Case:
    observation: Observation
    expected: tuple[int, ...]


def execute(action: str, values: tuple[int, ...]) -> tuple[int, ...]:
    if action == "keep":
        return values
    if action == "reverse":
        return values[::-1]
    if action == "sort":
        return tuple(sorted(values))
    raise ValueError(f"unknown action: {action}")


def reward(case: Case, action: str) -> int:
    return int(execute(action, case.observation[1]) == case.expected)


def evaluate(policy: Policy, cases: Sequence[Case]) -> float:
    if not cases:
        raise ValueError("benchmark requires at least one case")
    return sum(reward(case, policy(case.observation)) for case in cases) / len(cases)


def dataset(split: str) -> tuple[Case, ...]:
    starts = {"train": 0, "validation": 100, "test": 200}
    if split not in starts:
        raise ValueError(f"unknown split: {split}")
    cases = []
    for offset in range(starts[split], starts[split] + 8):
        values = (offset + 2, offset + 1, offset + 3)
        cases.extend(
            (
                Case(("preserve order", values), values),
                Case(("last to first", values), (offset + 3, offset + 1, offset + 2)),
                Case(("ascending order", values), (offset + 1, offset + 2, offset + 3)),
            )
        )
    return tuple(cases)
