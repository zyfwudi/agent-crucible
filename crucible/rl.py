"""Reward-driven, epsilon-greedy routing over a fixed action set."""

from collections.abc import Sequence
from copy import deepcopy
from random import Random

from .benchmark import ACTIONS, Case, Observation, reward


class Bandit:
    def __init__(self) -> None:
        self.estimates: dict[tuple[str, str], float] = {}
        self.counts: dict[tuple[str, str], int] = {}

    def choose(self, observation: Observation) -> str:
        instruction, _ = observation
        return max(ACTIONS, key=lambda action: self.estimates.get((instruction, action), 0))

    def trained(self, cases: Sequence[Case], episodes: int, seed: int) -> "Bandit":
        if not cases or episodes < 1:
            raise ValueError("training requires cases and positive episodes")
        candidate = deepcopy(self)
        rng = Random(seed)
        for _ in range(episodes):
            case = rng.choice(cases)
            observation = case.observation
            action = rng.choice(ACTIONS) if rng.random() < 0.2 else candidate.choose(observation)
            key = (observation[0], action)
            count = candidate.counts.get(key, 0) + 1
            estimate = candidate.estimates.get(key, 0.0)
            candidate.counts[key] = count
            candidate.estimates[key] = estimate + (reward(case, action) - estimate) / count
        return candidate
