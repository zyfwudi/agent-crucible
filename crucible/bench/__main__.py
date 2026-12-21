"""python -m crucible.bench --help"""
import argparse
import json
from pathlib import Path
import sys

from . import adapters, demo, schema
from .store import Store


def parser():
    cli = argparse.ArgumentParser(prog="python -m crucible.bench")
    cli.add_argument("--db", default="runs/benchmark.sqlite3")
    cli.add_argument("--plugin", action="append", default=[], metavar="NAME=MODULE:FUNCTION")
    commands = cli.add_subparsers(dest="command", required=True)
    commands.add_parser("init", help="Add the offline demo, without overwriting changes")
    for kind in ("dataset", "suite"):
        p = commands.add_parser(kind, help=f"Import, list or export {kind} JSON")
        actions = p.add_subparsers(dest="action", required=True)
        actions.add_parser("list")
        actions.add_parser("import").add_argument("path", type=Path)
        actions.add_parser("show").add_argument("id")
    p = commands.add_parser("run", help="Run a suite and persist its report")
    p.add_argument("suite")
    p.add_argument("--dataset")
    p.add_argument("--model", default="demo-balanced")
    p.add_argument("--executor", choices=["replay", "http"], default="replay")
    p.add_argument("--case", action="append", dest="case_ids")
    p.add_argument("--repeats", type=int, default=1)
    p.add_argument("--workers", type=int, default=4)
    p.add_argument("--schedule", choices=["rounds", "pool"], default="rounds")
    p.add_argument("--fail-on-regression", action="store_true",
                   help="Nonzero exit if any trial does not pass (including pending or errors)")
    commands.add_parser("history")
    p = commands.add_parser("report")
    p.add_argument("id")
    p.add_argument("--summary", action="store_true")
    p = commands.add_parser("compare")
    p.add_argument("dataset")
    p.add_argument("ids", nargs="+")
    p = commands.add_parser("review")
    p.add_argument("run")
    p.add_argument("case")
    p.add_argument("repetition", type=int)
    p.add_argument("evaluator")
    p.add_argument("score", type=float)
    p.add_argument("--note", default="")
    commands.add_parser("web").add_argument("--port", type=int, default=4601)
    return cli


def main(argv=None):
    args = parser().parse_args(argv)
    try:
        store = Store(args.db)
        cmd = args.command
        status = 0
        if cmd == "init":
            demo.seed(store)
            output = {"suite": "demo", "dataset": "demo"}
        elif cmd in ("dataset", "suite"):
            kind = cmd + "s"
            if args.action == "import":
                with args.path.open("rb") as file:
                    output = store.save(kind, schema.decode(file.read(schema.MAX_JSON + 1)))
            elif args.action == "show":
                output = store.get(kind, args.id)
            else:
                output = store.documents(kind)
        elif cmd == "run":
            plugins = adapters.load(args.plugin)
            options = vars(args).copy()
            if options["dataset"] is None:
                options.pop("dataset")
            job = store.start(args.suite, options, http=plugins["agent"] is not None)
            store.execute(job, **plugins)
            output = store.report(job[0], trials=False)
            if output["status"] == "error":
                status = 2
            elif args.fail_on_regression and output["summary"]["pass"] != output["summary"]["total"]:
                status = 1
        elif cmd == "history":
            output = store.history()
        elif cmd == "report":
            output = store.report(args.id, trials=not args.summary)
        elif cmd == "compare":
            output = store.compare(args.dataset, args.ids)
        elif cmd == "review":
            output = store.review(args.run, args.case, args.repetition, args.evaluator, args.score, args.note)
        elif cmd == "web":
            from .web import serve
            serve(store, adapters.load(args.plugin), args.port)
            return 0
        print(json.dumps(output, ensure_ascii=False, indent=2, allow_nan=False))
        return status
    except (ValueError, KeyError, OSError, ImportError, AttributeError) as exc:
        print(f"Benchmark: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
