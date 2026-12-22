"""SQLite persistence shared by CLI and loopback Web UI."""
from contextlib import contextmanager
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
import json
import sqlite3
import uuid

from . import engine, schema


def stamp():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def digest(value):
    return sha256(schema.encode(value).encode()).hexdigest()


class Store:
    def __init__(self, filename):
        self.path = Path(filename)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.db() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript("""
                CREATE TABLE IF NOT EXISTS documents(
                    kind TEXT, id TEXT, body TEXT NOT NULL, PRIMARY KEY(kind,id)
                );
                CREATE TABLE IF NOT EXISTS runs(
                    id TEXT PRIMARY KEY, created_at TEXT NOT NULL, status TEXT NOT NULL,
                    specification TEXT NOT NULL, error TEXT
                );
                CREATE TABLE IF NOT EXISTS trials(
                    run_id TEXT REFERENCES runs(id), case_id TEXT, repetition INTEGER,
                    body TEXT NOT NULL, PRIMARY KEY(run_id,case_id,repetition)
                );
            """)

    @contextmanager
    def db(self):
        db = sqlite3.connect(self.path, timeout=15)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        try:
            with db:
                yield db
        finally:
            db.close()

    def save(self, kind, body, *, only_new=False):
        validators = {"datasets": schema.dataset, "suites": schema.suite}
        if kind not in validators:
            raise ValueError("Unknown document kind")
        validators[kind](body)
        raw = schema.encode(body)
        if len(raw.encode()) > schema.MAX_JSON:
            raise ValueError("Document exceeds 2 MB")
        with self.db() as db:
            sql = "INSERT OR IGNORE" if only_new else "INSERT OR REPLACE"
            db.execute(sql + " INTO documents VALUES (?,?,?)", (kind, body["id"], raw))
        return body

    def get(self, kind, id):
        with self.db() as db:
            row = db.execute("SELECT body FROM documents WHERE kind=? AND id=?", (kind, id)).fetchone()
        if row is None:
            raise KeyError(f"{kind}/{id} not found")
        return json.loads(row["body"])

    def documents(self, kind):
        with self.db() as db:
            rows = db.execute("SELECT id,json_extract(body,'$.name') name, "
                              "json_array_length(body,'$.cases') cases "
                              "FROM documents WHERE kind=? ORDER BY id", (kind,)).fetchall()
        return [dict(row) for row in rows]

    def start(self, suite_id, overrides, *, http=False):
        suite = self.get("suites", suite_id)
        ds = self.get("datasets", schema.key(overrides.get("dataset", suite["dataset"]), "dataset id"))
        options = engine.options_for({**suite.get("run_defaults", {}), **overrides})
        if options["executor"] == "http" and not http:
            raise ValueError("HTTP agent adapter is not configured")
        cases = engine.choose(ds, options["case_ids"])
        ids = [case["id"] for case in cases]
        total = len(ids) * options["repeats"]
        if total > 1000:
            raise ValueError("A run may execute at most 1,000 trials")
        options["case_ids"] = ids
        spec = dict(dataset=dict(id=ds["id"], name=ds["name"], version=digest(ds)), suite=suite,
                    suite_version=digest(suite), options=options, total=total)
        # Keep the exact inputs needed to reproduce each run after dataset edits.
        spec["cases"] = cases
        run_id = uuid.uuid4().hex
        with self.db() as db:
            db.execute("INSERT INTO runs VALUES (?,?,?,?,NULL)", (run_id, stamp(), "running", schema.encode(spec)))
        return run_id, ds, suite, options

    def execute(self, job, **adapters):
        run_id, ds, suite, options = job

        def record(trial):
            with self.db() as db:
                db.execute("INSERT INTO trials VALUES (?,?,?,?)", (run_id, trial["case_id"],
                           trial["repetition"], schema.encode(trial)))

        status, error = "complete", None
        try:
            engine.run(ds, suite, options, record, **adapters)
        except BaseException as exc:
            status, error = "error", engine.message(exc)
            if not isinstance(exc, Exception):
                raise
        finally:
            with self.db() as db:
                db.execute("UPDATE runs SET status=?,error=? WHERE id=?", (status, error, run_id))

    def history(self, limit=50, dataset_id=None):
        with self.db() as db:
            rows = db.execute("""
                SELECT id, created_at, status, error,
                  json_extract(specification,'$.suite.id') suite,
                  json_extract(specification,'$.dataset.id') dataset,
                  json_extract(specification,'$.options.model') model,
                  json_extract(specification,'$.total') total
                  FROM runs
                  WHERE (? IS NULL OR json_extract(specification,'$.dataset.id')=?)
                  ORDER BY created_at DESC, rowid DESC LIMIT ?
            """, (dataset_id, dataset_id, limit)).fetchall()
        return [dict(row) for row in rows]

    def report(self, run_id, *, trials=True, compact=False):
        with self.db() as db:
            db.execute("BEGIN")
            row = db.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
            if row is None:
                raise KeyError("Run not found")
            report = dict(row)
            projection = "body"
            if compact or not trials:
                projection = """json_object(
                    'case_id',case_id,'repetition',repetition,'score',json_extract(body,'$.score'),
                    'status',json_extract(body,'$.status'),'grades',json_extract(body,'$.grades'),
                    'execution_error',json_extract(body,'$.execution_error'),
                    'process',json_object('latency_ms',json_extract(body,'$.process.latency_ms'),
                                          'tokens',json_extract(body,'$.process.tokens'))
                )"""
            trial_rows = db.execute(f"SELECT {projection} body FROM trials WHERE run_id=? ORDER BY repetition,case_id",
                                    (run_id,)).fetchall()
        spec = json.loads(report.pop("specification"))
        spec.pop("cases")
        output = [json.loads(r["body"]) for r in trial_rows]
        report.update(spec, summary=engine.summarize(output, spec["total"]))
        if trials:
            report["trials"] = [
                {k: t[k] for k in ("case_id", "repetition", "score", "status")} for t in output
            ] if compact else output
        return report

    def trial(self, run_id, case_id, repetition):
        with self.db() as db:
            row = db.execute("SELECT body FROM trials WHERE run_id=? AND case_id=? AND repetition=?",
                             (run_id, case_id, repetition)).fetchone()
        if row is None:
            raise KeyError("Trial not found")
        return json.loads(row["body"])

    def leaderboard(self, dataset_id):
        """Latest completed run per model, grouped by comparable current-dataset cohorts."""
        current = self.get("datasets", dataset_id)
        version = digest(current)
        groups = {}
        for history in self.history(limit=50, dataset_id=dataset_id):
            if history["status"] != "complete":
                continue
            r = self.report(history["id"], trials=False)
            if r["dataset"]["version"] != version:
                continue
            opts = r["options"]
            cohort = digest([r["suite_version"], opts["executor"], opts["case_ids"], opts["repeats"]])
            group = groups.setdefault(cohort, dict(id=cohort, suite=r["suite"]["name"],
                suite_id=r["suite"]["id"], suite_version=r["suite_version"], executor=opts["executor"],
                case_count=len(opts["case_ids"]), repeats=opts["repeats"], rows=[]))
            if any(row["model"] == opts["model"] for row in group["rows"]):
                continue
            group["rows"].append(dict(id=r["id"], model=opts["model"], summary=r["summary"],
                                     created_at=r["created_at"], workers=opts["workers"], schedule=opts["schedule"]))
        return list(groups.values())

    def compare(self, dataset_id, run_ids):
        if len(run_ids) < 2 or len(set(run_ids)) != len(run_ids):
            raise ValueError("Choose at least two distinct runs")
        reports = [self.report(r, trials=False) for r in run_ids]
        def cohort(r):
            return (r["dataset"]["version"], r["suite_version"], r["options"]["case_ids"],
                    r["options"]["executor"], r["options"]["repeats"])
        if any(r["dataset"]["id"] != dataset_id or r["status"] != "complete"
               or cohort(r) != cohort(reports[0]) for r in reports):
            raise ValueError("Runs must be completed and share dataset version, suite, executor, case set and repeats")
        return reports

    def review(self, run_id, cid, repetition, evaluator, score, note):
        schema.number(score, 0, 1, "score")
        schema.string(note, "review note", 4000, empty=True)
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT body FROM trials WHERE run_id=? AND case_id=? AND repetition=?",
                             (run_id, cid, repetition)).fetchone()
            if row is None:
                raise KeyError("Trial not found")
            trial = json.loads(row["body"])
            grade = next((g for g in trial["grades"] if g["id"] == evaluator and g["type"] == "manual"), None)
            if grade is None:
                raise KeyError("Manual evaluator not found")
            grade.update(score=score, reason=note, reviewed_at=stamp(),
                         status="pass" if score >= grade["threshold"] else "fail")
            engine.recompute(trial)
            db.execute("UPDATE trials SET body=? WHERE run_id=? AND case_id=? AND repetition=?",
                       (schema.encode(trial), run_id, cid, repetition))
        return trial
