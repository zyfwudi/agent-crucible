"""Validate version-one benchmark documents at their trust boundary."""
import json
import math
import re
from pathlib import PurePosixPath

MAX_JSON = 2_000_000
KEY = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\Z")
RULES = {"eq", "contains", "exists", "lte", "gte", "subset"}
PHASES = {
    "process": {"steps", "tools", "tool_calls", "trace", "tokens", "latency_ms"},
    "outcome": {"answer", "artifacts", "diff"},
}


def reject_constant(raw):
    raise ValueError(f"Non-finite JSON number: {raw}")


def unique_pairs(pairs):
    out = {}
    for k, v in pairs:
        if k in out:
            raise ValueError("Duplicate JSON object key")
        out[k] = v
    return out


def decode(raw):
    if len(raw) > MAX_JSON:
        raise ValueError("JSON exceeds 2 MB")
    try:
        obj = json.loads(raw, parse_constant=reject_constant, object_pairs_hook=unique_pairs)
        encode(obj)
        return obj
    except (RecursionError, OverflowError) as exc:
        raise ValueError("JSON is too deeply nested or numeric value is too large") from exc


def encode(obj):
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, allow_nan=False)


def obj(value, label):
    if not isinstance(value, dict):
        raise ValueError(f"{label} must be an object")
    return value


def items(value, label, maximum=500):
    if not isinstance(value, list) or len(value) > maximum:
        raise ValueError(f"{label} must be a list of up to {maximum} items")
    return value


def string(value, label, maximum=100_000, empty=False):
    if not isinstance(value, str) or len(value) > maximum or (not empty and not value.strip()):
        raise ValueError(f"Invalid {label}")
    return value


def key(value, label="id"):
    if not isinstance(value, str) or not KEY.fullmatch(value):
        raise ValueError(f"Invalid {label}: use letters, digits, underscore or hyphen")
    return value


def number(value, low, high, label):
    if type(value) not in (int, float) or not low <= value <= high or not math.isfinite(value):
        raise ValueError(f"{label} must be between {low} and {high}")
    return value


def integer(value, low, high, label):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"{label} must be an integer between {low} and {high}")
    return value


def path(value):
    string(value, "artifact path", 200)
    p = PurePosixPath(value)
    if p.is_absolute() or str(p) != value or ".." in p.parts or value == "." or any(ord(c) < 32 for c in value) or "\\" in value:
        raise ValueError("Artifact paths must be normalized relative POSIX paths")
    return value


def files(value):
    obj(value, "artifacts")
    if len(value) > 100:
        raise ValueError("Too many artifacts")
    for name, content in value.items():
        path(name)
        string(content, "artifact text", empty=True)
    return value


def dataset(data):
    obj(data, "dataset")
    key(data.get("id"))
    string(data.get("name"), "dataset name", 200)
    cases = items(data.get("cases"), "cases")
    if not cases:
        raise ValueError("Dataset has no cases")
    ids = set()
    for case in cases:
        obj(case, "case")
        cid = key(case.get("id"), "case id")
        if cid in ids:
            raise ValueError(f"Duplicate case {cid}")
        ids.add(cid)
        string(case.get("prompt"), "case prompt")
        string(case.get("name", cid), "case name", 200)
        for tag in items(case.get("tags", []), "tags", 20):
            string(tag, "tag", 100)
        obj(case.get("input", {}), "case input")
        expected = obj(case.get("expected", {}), "expected")
        images(expected.get("screenshots", {}))
        files(case.get("baseline", {}))
        for model, response in obj(case.get("replay", {}), "replay").items():
            string(model, "replay model", 120)
            observation(response)
    return data


def images(value):
    from .visual import png
    obj(value, "screenshots")
    if len(value) > 5:
        raise ValueError("At most five screenshots per observation")
    for filename, data in value.items():
        path(filename)
        png(data)
    return value


def observation(data):
    obj(data, "agent observation")
    string(data.get("answer", ""), "answer", empty=True)
    for event in items(data.get("trace", []), "trace", 1000):
        obj(event, "trace event")
        string(event.get("type"), "event type", 50)
        if event["type"] == "tool":
            string(event.get("name"), "tool name", 120)
    files(data.get("artifacts", {}))
    images(data.get("screenshots", {}))
    if "tokens" in data:
        integer(data["tokens"], 0, 100_000_000, "tokens")
    if "latency_ms" in data:
        number(data["latency_ms"], 0, 1e9, "latency_ms")
    return data


def rule(r, phase):
    obj(r, "rule")
    field = string(r.get("field"), "rule field", 300)
    # Slash separates object keys; '/' in an artifact filename is encoded as ~1.
    if field.split("/")[0] not in PHASES[phase]:
        raise ValueError(f"{field} is not part of the {phase} view")
    if r.get("op") not in tuple(RULES):
        raise ValueError("Unsupported rule operation")
    if "expected" in r:
        string(r["expected"], "expected field", 300)
    if r["op"] != "exists" and ("value" in r) == ("expected" in r):
        raise ValueError("Provide exactly one of value or expected for this rule")
    number(r.get("weight", 1), 0.000001, 1000, "weight")


def suite(data):
    obj(data, "suite")
    key(data.get("id"))
    string(data.get("name"), "suite name", 200)
    key(data.get("dataset"), "dataset id")
    string(data.get("instruction", ""), "instruction", empty=True)
    defaults = obj(data.get("run_defaults", {}), "run defaults")
    if set(defaults) - {"executor", "model", "repeats", "workers", "schedule"}:
        raise ValueError("Unknown run default")
    if "executor" in defaults and defaults["executor"] not in ("replay", "http"):
        raise ValueError("Invalid default executor")
    if "schedule" in defaults and defaults["schedule"] not in ("rounds", "pool"):
        raise ValueError("Invalid default schedule")
    if "model" in defaults:
        string(defaults["model"], "default model", 120)
    if "repeats" in defaults:
        integer(defaults["repeats"], 1, 50, "default repeats")
    if "workers" in defaults:
        integer(defaults["workers"], 1, 32, "default workers")
    evaluators = items(data.get("evaluators"), "evaluators", 30)
    if not evaluators:
        raise ValueError("Suite has no evaluators")
    names = set()
    for ev in evaluators:
        obj(ev, "evaluator")
        name = key(ev.get("id"), "evaluator id")
        if name in names:
            raise ValueError(f"Duplicate evaluator {name}")
        names.add(name)
        phase = ev.get("phase")
        if phase not in tuple(PHASES):
            raise ValueError("phase must be process or outcome")
        typ = ev.get("type")
        number(ev.get("threshold", 1), 0, 1, "threshold")
        number(ev.get("weight", 1), 0.000001, 1000, "weight")
        if "artifact_paths" in ev:
            for name in items(ev["artifact_paths"], "artifact_paths", 100):
                path(name)
        if "screenshot_paths" in ev:
            for name in items(ev["screenshot_paths"], "screenshot_paths", 5):
                path(name)
        for flag in ("include_diff", "include_answer"):
            if flag in ev and type(ev[flag]) is not bool:
                raise ValueError(f"{flag} must be boolean")
        if typ in ("assert", "rubric"):
            rules = items(ev.get("rules"), "rules", 100)
            if not rules:
                raise ValueError("Evaluator has no rules")
            for r in rules:
                rule(r, phase)
        elif typ == "llm-judge":
            string(ev.get("prompt"), "judge prompt")
            string(ev.get("model", "default"), "judge model", 120)
        elif typ == "screenshot":
            if phase != "outcome":
                raise ValueError("Screenshot evaluation requires the outcome phase")
            path(ev.get("screenshot"))
            path(ev.get("reference", ev["screenshot"]))
            integer(ev.get("tolerance", 0), 0, 255, "pixel tolerance")
        elif typ == "script":
            key(ev.get("plugin"), "plugin id")
        elif typ != "manual":
            raise ValueError("Unknown evaluator type")
    return data
