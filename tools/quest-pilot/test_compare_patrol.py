"""Exercise direction and timing measurements without a GPU or a running patrol."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]/'tools/quest-pilot'))
import compare_patrol


class PatrolComparison(unittest.TestCase):
    """Keep the offline comparison causal."""

    def test_future_images_and_intervening_inputs_are_excluded(self):
        """Some preceding images are too late, others too old."""
        turns = [dict(at=at, previous=prev) for at, prev in
                 [(35, 10), (29, 20), (7, 0), (282, 15)]]
        pairs, excluded = compare_patrol.align(turns, [5, 17, 25, 31])
        self.assertEqual([p['sample'] for p in pairs], [2])
        self.assertEqual(excluded, dict(interveningInput=1, noFrame=1, stale=1))

    def test_slow_prediction_must_be_ready_before_the_turn(self):
        """A faster result from one image earlier can still be used."""
        times = [10, 20, 40, 70, 100, 120]
        predictions = {i: dict(ms=24, dx=dx) for i, dx in enumerate([20, -10, 0, None, 7, 5])}
        turns = [dict(at=50, previous=10, expected=-1), dict(at=125, previous=99, expected=1)]
        pairs, _ = compare_patrol.align(turns, times)
        summary = compare_patrol.summarize(pairs, times, predictions)
        self.assertEqual(summary['latest']['left']['straight'], 1)
        self.assertEqual(summary['latest']['right']['correct'], 1)
        self.assertEqual(summary['latestReady'], 0)
        self.assertEqual(summary['missedDeadline'], 1)
        self.assertEqual(summary['inTime']['left']['correct'], 1)
        self.assertEqual(summary['eligiblePairs'][0]['sample'], 1)
