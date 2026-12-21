"""Deterministic, synthetic dataset; neither model name refers to a live model."""
from .schema import decode


def seed(store):
    from importlib.resources import files
    root = files("crucible.bench").joinpath("assets")
    for name, kind in (("demo-dataset", "datasets"), ("demo-suite", "suites")):
        store.save(kind, decode(root.joinpath(name + ".json").read_bytes()), only_new=True)
