import unittest
from unittest.mock import patch

from crucible import rsi
from crucible.benchmark import dataset, evaluate, reward
from crucible.rl import Bandit


class PipelineTests(unittest.TestCase):
    def test_splits_do_not_share_observations(self):
        splits = [{c.observation for c in dataset(s)} for s in ("train", "validation", "test")]
        self.assertTrue(splits[0].isdisjoint(splits[1] | splits[2]))
        self.assertTrue(splits[1].isdisjoint(splits[2]))

    def test_reward_and_baseline(self):
        cases = dataset("test")
        self.assertEqual(reward(cases[1], "reverse"), 1)
        self.assertEqual(reward(cases[1], "keep"), 0)
        self.assertAlmostEqual(evaluate(Bandit().choose, cases), 1 / 3)

    def test_training_keeps_baseline_unmodified(self):
        baseline = Bandit()
        candidate = baseline.trained(dataset("train"), episodes=120, seed=42)
        self.assertEqual(baseline.counts, {})
        self.assertTrue(candidate.counts)

    def test_loop_is_deterministic_and_rejects_ties(self):
        first = rsi.run()
        self.assertEqual(first, rsi.run())
        self.assertGreater(first["test_final"], first["test_baseline"])
        self.assertTrue(first["rounds"][0]["accepted"])
        self.assertFalse(first["rounds"][1]["accepted"])

    def test_test_data_only_loaded_after_candidate_selection(self):
        with patch.object(rsi, "dataset", wraps=dataset) as splits:
            rsi.run()
        self.assertEqual([call.args for call in splits.call_args_list], [("train",), ("validation",), ("test",)])

    def test_empty_inputs_and_invalid_budgets(self):
        with self.assertRaises(ValueError):
            evaluate(Bandit().choose, [])
        with self.assertRaises(ValueError):
            rsi.run(rounds=0)
