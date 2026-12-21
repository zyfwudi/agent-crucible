"""Bounded candidate loop: train, validate, keep or discard, then test."""

import json

from .benchmark import dataset, evaluate
from .rl import Bandit


def run(rounds: int = 4, episodes: int = 120, seed: int = 42) -> dict:
    if not 1 <= rounds <= 100 or not 1 <= episodes <= 100_000:
        raise ValueError("use 1–100 rounds and 1–100000 episodes per round")
    train = dataset("train")
    validation = dataset("validation")
    baseline = Bandit()
    incumbent = baseline
    score = evaluate(incumbent.choose, validation)
    history = []
    for step in range(rounds):
        candidate = incumbent.trained(train, episodes, seed + step)
        candidate_score = evaluate(candidate.choose, validation)
        accepted = candidate_score > score
        if accepted:
            incumbent, score = candidate, candidate_score
        history.append(
            {
                "round": step + 1,
                "validation_candidate": candidate_score,
                "validation_incumbent": score,
                "accepted": accepted,
            }
        )

    held_out = dataset("test")
    return {
        "seed": seed,
        "test_cases": len(held_out),
        "test_baseline": evaluate(baseline.choose, held_out),
        "test_final": evaluate(incumbent.choose, held_out),
        "rounds": history,
    }


if __name__ == "__main__":
    print(json.dumps(run(), indent=2))
