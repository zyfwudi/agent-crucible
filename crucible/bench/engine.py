"""Shared execution and scoring. No shell, tool invocation, or artifact writes."""
from concurrent.futures import ThreadPoolExecutor, as_completed
from difflib import unified_diff
from statistics import mean
from time import perf_counter
import math

from . import schema

MISSING = object()


def lookup(value, pointer):
    for part in pointer.split("/"):
        if not isinstance(value, dict):
            return MISSING
        value = value.get(part.replace("~1", "/").replace("~0", "~"), MISSING)
    return value


def match(actual, op, expected):
    if op == "exists":
        return actual is not MISSING
    if actual is MISSING or expected is MISSING:
        return False
    if op == "eq":
        return schema.encode(actual) == schema.encode(expected)
    if op == "contains":
        if isinstance(actual, str) and isinstance(expected, str):
            return expected in actual
        return isinstance(actual, list) and any(match(item, "eq", expected) for item in actual)
    if op == "subset":
        return isinstance(actual, list) and isinstance(expected, list) and all(
            match(actual, "contains", item) for item in expected
        )
    if type(actual) not in (int, float) or type(expected) not in (int, float):
        return False
    return actual <= expected if op == "lte" else actual >= expected


def process_view(obs, elapsed, executor):
    trace = obs.get("trace", [])
    tools = [event["name"] for event in trace if event["type"] == "tool"]
    return dict(steps=len(trace), tools=tools, tool_calls=len(tools),
                trace=trace, tokens=obs.get("tokens"),
                latency_ms=elapsed if executor == "http" else obs.get("latency_ms"),
                reported_latency_ms=obs.get("latency_ms"))


def outcome_view(obs, baseline, ev):
    artifacts = obs.get("artifacts", {})
    paths = ev.get("artifact_paths", sorted(set(artifacts) | set(baseline)))
    view = dict(artifacts={p: artifacts[p] for p in paths if p in artifacts})
    if ev.get("include_answer", True):
        view["answer"] = obs.get("answer", "")
    screenshots = obs.get("screenshots", {})
    image_paths = ev.get("screenshot_paths", sorted(screenshots) if not ev else [])
    if ev.get("type") == "screenshot":
        image_paths = [ev["screenshot"]]
    if image_paths:
        view["screenshots"] = {p: screenshots[p] for p in image_paths if p in screenshots}
    if ev.get("include_diff", "artifact_paths" not in ev):
        diff = {}
        for p in paths:
            before, after = baseline.get(p, ""), artifacts.get(p, "")
            delta = list(unified_diff(before.splitlines(keepends=True), after.splitlines(keepends=True),
                                      fromfile=f"a/{p}" if p in baseline else "/dev/null",
                                      tofile=f"b/{p}" if p in artifacts else "/dev/null"))
            if delta:
                diff[p] = "".join(line if line.endswith("\n") else line + "\n\\ No newline at end of file\n" for line in delta)
        view["diff"] = diff
    return view


def result(ev, score=None, reason="", state=None):
    if score is not None:
        schema.number(score, 0, 1, "score")
    schema.string(reason, "reason", 4000, empty=True)
    threshold = ev.get("threshold", 1)
    return dict(id=ev["id"], phase=ev["phase"], type=ev["type"], weight=ev.get("weight", 1),
                threshold=threshold, score=score, reason=reason,
                status=state or ("pass" if score >= threshold else "fail"))


def evaluate(ev, view, expected, *, judge=None, plugins=None):
    typ = ev["type"]
    if typ == "manual":
        return result(ev, reason="Waiting for manual review", state="pending")
    if typ == "screenshot":
        from .visual import compare
        ref = expected.get("screenshots", {}).get(ev.get("reference", ev["screenshot"]))
        if ref is None:
            raise ValueError("Reference screenshot is missing")
        shot = view.get("screenshots", {}).get(ev["screenshot"])
        if shot is None:
            return result(ev, 0, "Required screenshot is missing")
        grade = compare(shot, ref, ev.get("tolerance", 0))
        return result(ev, grade["score"], grade["reason"])
    if typ in ("assert", "rubric"):
        if any("expected" in r and lookup(expected, r["expected"]) is MISSING for r in ev["rules"]):
            raise ValueError("Expected fixture field is missing")
        checks = [(r, match(lookup(view, r["field"]), r["op"],
                            lookup(expected, r["expected"]) if "expected" in r else r.get("value")))
                  for r in ev["rules"]]
        score = float(all(ok for _, ok in checks))
        if typ == "rubric":
            score = sum(r.get("weight", 1) for r, ok in checks if ok) / sum(r.get("weight", 1) for r, _ in checks)
        missed = [f'{r["field"]} {r["op"]}' for r, ok in checks if not ok]
        return result(ev, score, ("Unmet: " + ", ".join(missed))[:4000] if missed else "All rules met")
    # Reference images are only needed by the dedicated pixel evaluator.
    payload = dict(phase=ev["phase"], evidence=view,
                   expected={k: v for k, v in expected.items() if k != "screenshots"})
    if typ == "llm-judge":
        if judge is None:
            raise ValueError("Judge adapter is not configured")
        grade = judge(dict(payload, model=ev.get("model", "default"), prompt=ev["prompt"]))
    else:
        scorer = (plugins or {}).get(ev["plugin"])
        if scorer is None:
            raise ValueError("Scoring plugin is not registered")
        grade = scorer(payload)
    schema.obj(grade, "grade")
    schema.number(grade.get("score"), 0, 1, "score")
    return result(ev, grade["score"], grade.get("reason", ""))


def recompute(trial):
    if trial.get("execution_error"):
        return
    grades = trial["grades"]
    states = {g["status"] for g in grades}
    trial["status"] = next(s for s in ("error", "pending", "fail", "pass") if s in states)
    trial["score"] = (None if states & {"error", "pending"} else
                      sum(g["score"] * g["weight"] for g in grades) / sum(g["weight"] for g in grades))


def replay(case, request):
    if request["model"] not in case.get("replay", {}):
        raise ValueError("No replay observation for selected model")
    return case["replay"][request["model"]]


def execute(case, suite, options, repeat, *, agent=None, judge=None, plugins=None):
    request = dict(case_id=case["id"], model=options["model"], repetition=repeat, input=case.get("input", {}),
                   prompt="\n\n".join(filter(None, (suite.get("instruction"), case["prompt"]))))
    start = perf_counter()
    trial = dict(case_id=case["id"], repetition=repeat, grades=[], score=None)
    try:
        obs = schema.observation(replay(case, request) if options["executor"] == "replay" else agent(request))
        wall = (perf_counter() - start) * 1000
        if len(schema.encode(obs).encode()) > schema.MAX_JSON:
            raise ValueError("Agent observation exceeds 2 MB")
        process = process_view(obs, wall, options["executor"])
        trial.update(process=process, outcome=outcome_view(obs, case.get("baseline", {}), {}),
                     execution_wall_ms=wall)
    except Exception as exc:
        trial.update(status="error", execution_error=message(exc))
        return trial
    for ev in suite["evaluators"]:
        try:
            view = process if ev["phase"] == "process" else outcome_view(obs, case.get("baseline", {}), ev)
            grade = evaluate(ev, view, case.get("expected", {}), judge=judge, plugins=plugins)
        except Exception as exc:
            grade = result(ev, reason=message(exc), state="error")
        trial["grades"].append(grade)
    recompute(trial)
    return trial


def message(exc):
    # Adapters expose curated errors; do not persist arbitrary provider/plugin messages.
    return str(exc)[:400] if type(exc) is ValueError else type(exc).__name__


def choose(ds, ids):
    if ids is None:
        return ds["cases"]
    if not ids or len(set(ids)) != len(ids):
        raise ValueError("Case selection must be non-empty and unique")
    cases = [case for case in ds["cases"] if case["id"] in ids]
    if len(cases) != len(ids):
        raise ValueError("Case selection contains an unknown ID")
    return cases


def options_for(raw):
    schema.obj(raw, "run options")
    options = dict(model=schema.string(raw.get("model", "demo-balanced"), "model", 120),
                   executor=raw.get("executor", "replay"),
                   repeats=schema.integer(raw.get("repeats", 1), 1, 50, "repeats"),
                   workers=schema.integer(raw.get("workers", 4), 1, 32, "workers"),
                   schedule=raw.get("schedule", "rounds"),
                   case_ids=raw.get("case_ids"))
    if options["executor"] not in ("replay", "http") or options["schedule"] not in ("rounds", "pool"):
        raise ValueError("Unknown executor or schedule")
    if options["case_ids"] is not None:
        for cid in schema.items(options["case_ids"], "case_ids"):
            schema.key(cid, "case id")
    return options


def run(ds, suite, options, record, *, agent=None, judge=None, plugins=None):
    cases = choose(ds, options["case_ids"])
    rounds = [[(case, repeat) for case in cases] for repeat in range(1, options["repeats"] + 1)]
    batches = rounds if options["schedule"] == "rounds" else [[job for batch in rounds for job in batch]]
    with ThreadPoolExecutor(max_workers=options["workers"]) as pool:
        for batch in batches:
            futures = [pool.submit(execute, case, suite, options, rep, agent=agent, judge=judge, plugins=plugins)
                       for case, rep in batch]
            for f in as_completed(futures):
                record(f.result())


def summarize(trials, total):
    counts = {s: sum(t["status"] == s for t in trials) for s in ("pass", "fail", "pending", "error")}
    scores = [t["score"] for t in trials if t["score"] is not None]
    executed = [t for t in trials if not t.get("execution_error")]
    latency = sorted(t["process"]["latency_ms"] for t in executed if t["process"]["latency_ms"] is not None)
    tokens = [t["process"]["tokens"] for t in executed if t["process"]["tokens"] is not None]
    metrics = {}
    for t in trials:
        for g in t["grades"]:
            if g["score"] is not None:
                metrics.setdefault(g["id"], []).append(g["score"])
    scored = counts["pass"] + counts["fail"]
    return dict(total=total, completed=len(trials), **counts,
                pass_rate=counts["pass"] / scored if scored else None,
                average=mean(scores) if scores else None,
                p95_ms=latency[math.ceil(.95 * len(latency)) - 1] if latency else None,
                average_tokens=mean(tokens) if tokens else None,
                metrics={k: dict(average=mean(v), n=len(v)) for k, v in metrics.items()})
