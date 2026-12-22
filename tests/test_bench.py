from base64 import b64encode
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock, Thread
from unittest import TestCase, mock
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import json
import subprocess
import sys
import time

from crucible.bench import adapters, demo, engine, schema, visual, web
from crucible.bench.store import Store


@contextmanager
def listening(server):
    thread = Thread(target=server.serve_forever, kwargs={"poll_interval": .02})
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}"
    finally:
        server.shutdown()
        thread.join()
        server.server_close()


class BenchTests(TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.db = str(Path(self.temp.name) / "bench.sqlite3")
        self.store = Store(self.db)
        demo.seed(self.store)

    def run_demo(self, **opts):
        job = self.store.start("demo", opts)
        self.store.execute(job)
        return self.store.report(job[0])

    def test_replay_selection_rounds_and_metrics(self):
        r = self.run_demo(case_ids=["flow", "checklist"], repeats=2, workers=2)
        self.assertEqual(r["options"]["case_ids"], ["checklist", "flow"])
        self.assertEqual(r["summary"]["pass"], 4)
        self.assertEqual(r["summary"]["p95_ms"], 240)
        self.assertEqual(r["summary"]["metrics"]["artifact-coverage"]["n"], 4)
        self.assertNotIn("trace", r["trials"][0]["outcome"])
        self.assertEqual(r["trials"][0]["outcome"]["diff"]["report.txt"].splitlines()[3], "-Draft")
        self.assertEqual(self.store.report(r["id"], compact=True)["summary"], r["summary"])
        self.assertNotIn("process", self.store.report(r["id"], compact=True)["trials"][0])

    def test_budget_assert_rubric_and_comparison(self):
        a = self.run_demo()
        b = self.run_demo(model="demo-fast", schedule="pool")
        self.assertEqual(b["summary"]["pass"], 1)
        self.assertEqual(b["summary"]["fail"], 2)
        self.assertEqual(b["summary"]["pass_rate"], 1 / 3)
        self.assertEqual(len(self.store.compare("demo", [a["id"], b["id"]])), 2)
        c = self.run_demo(case_ids=["flow"])
        with self.assertRaises(ValueError):
            self.store.compare("demo", [a["id"], c["id"]])
        ds = self.store.get("datasets", "demo")
        ds["cases"][0]["prompt"] += " changed"
        self.store.save("datasets", ds)
        c = self.run_demo()
        with self.assertRaises(ValueError):
            self.store.compare("demo", [a["id"], c["id"]])
        demo.seed(self.store)
        self.assertTrue(self.store.get("datasets", "demo")["cases"][0]["prompt"].endswith(" changed"))

    def test_suite_defaults_leaderboard_and_cli_override(self):
        suite = self.store.get("suites", "demo")
        suite["run_defaults"] = {"executor":"replay","model":"demo-fast","repeats":2,"workers":1,"schedule":"pool"}
        self.store.save("suites", suite)
        a = self.run_demo()
        self.assertEqual(a["summary"]["total"], 6)
        self.assertEqual(a["options"]["model"], "demo-fast")
        self.assertEqual(a["options"]["workers"], 1)
        self.assertEqual(a["options"]["schedule"], "pool")
        b = self.run_demo(model="demo-balanced")
        c = self.run_demo(model="demo-fast")
        d = self.run_demo(model="demo-balanced", case_ids=["flow"])
        groups = self.store.leaderboard("demo")
        self.assertEqual(len(groups), 2)
        all_cases = next(g for g in groups if g["case_count"] == 3)
        self.assertEqual({row["id"] for row in all_cases["rows"]}, {b["id"],c["id"]})
        cli = [sys.executable,"-m","crucible.bench","--db",self.db]
        result = json.loads(subprocess.check_output(cli+["run","demo","--repeats","1"],text=True))
        self.assertEqual(result["options"]["model"], "demo-fast")
        self.assertEqual(result["summary"]["total"],3)
        ds = self.store.get("datasets","demo")
        ds["cases"][0]["prompt"]+=" changed"
        self.store.save("datasets", ds)
        self.assertEqual(self.store.leaderboard("demo"),[])
        suite["run_defaults"]["workers"]=0
        with self.assertRaises(ValueError):
            self.store.save("suites",suite)

    def test_manual_grades_persist_and_recalculate(self):
        s = self.store.get("suites", "demo")
        s["evaluators"] = [dict(id="human", type="manual", phase="outcome", threshold=.75)]
        self.store.save("suites", s)
        r = self.run_demo(case_ids=["flow"])
        self.assertEqual(r["summary"]["pending"], 1)
        self.assertIsNone(r["summary"]["average"])
        self.store.review(r["id"], "flow", 1, "human", 0.75, "Checked")
        fresh = Store(self.db).report(r["id"])
        self.assertEqual(fresh["summary"]["pass"], 1)
        self.assertEqual(fresh["summary"]["average"], .75)
        self.assertEqual(fresh["trials"][0]["grades"][0]["reason"], "Checked")
        with self.assertRaises(ValueError):
            self.store.review(r["id"], "flow", 1, "human", True, "")

    def test_validation_and_scoring_errors(self):
        for raw in ('{"key":1,"key":2}', '{"x":NaN}', '{"x":1e1000}'):
            with self.assertRaises(ValueError):
                schema.decode(raw)
        for value in ("/path", "../x", "foo//bar", "C:\\absolute"):
            with self.assertRaises(ValueError):
                schema.path(value)
        s = self.store.get("suites", "demo")
        s["evaluators"][0]["phase"] = "outcome"
        with self.assertRaises(ValueError):
            self.store.save("suites", s)
        self.assertEqual(self.run_demo(model="unknown")["summary"]["error"], 3)
        for cid in ([],["missing"],["flow","flow"]):
            with self.assertRaises(ValueError):
                self.run_demo(case_ids=cid)

    def test_process_outcome_and_http_protocol(self):
        requests = []
        class Fixture(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass
            def do_POST(self):
                payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                requests.append((self.path, payload))
                response = (dict(answer="done", artifacts={"report.txt":"Hello", "hidden":"private"},
                                 trace=[dict(type="tool",name="lookup")], latency_ms=0)
                            if self.path=="/agent" else dict(score=.9,reason="Checked"))
                body = json.dumps(response).encode()
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        s = self.store.get("suites", "demo")
        s["evaluators"] = [
            dict(id="model",type="llm-judge",phase="outcome",model="judge-a",prompt="Assess report",threshold=.8,
                 artifact_paths=["report.txt"],include_diff=True),
            dict(id="trace",type="script",phase="process",plugin="trace"),
        ]
        self.store.save("suites", s)
        def scorer(payload):
            self.assertNotIn("artifacts", payload["evidence"])
            self.assertEqual(payload["evidence"]["tools"], ["lookup"])
            return dict(score=1)

        with listening(ThreadingHTTPServer(("127.0.0.1",0), Fixture)) as base:
            with mock.patch.dict("os.environ",{"CRUCIBLE_AGENT_URL":base+"/agent","CRUCIBLE_JUDGE_URL":base+"/judge"}):
                job = self.store.start("demo", {"executor":"http","case_ids":["flow"],"model":"candidate"}, http=True)
                self.store.execute(job, agent=adapters.endpoint("AGENT"), judge=adapters.endpoint("JUDGE"),
                                   plugins={"trace":scorer})
        r = self.store.report(job[0])
        self.assertEqual(r["summary"]["pass"], 1)
        self.assertGreater(r["summary"]["p95_ms"], 0)
        self.assertEqual([p for p,_ in requests], ["/agent","/judge"])
        self.assertNotIn("expected", requests[0][1])
        self.assertIn("只使用任务",requests[0][1]["prompt"])
        view = requests[1][1]["evidence"]
        self.assertEqual(requests[1][1]["model"], "judge-a")
        self.assertNotIn("trace",view)
        self.assertEqual(set(view["artifacts"]), {"report.txt"})
        self.assertIn("report.txt", view["diff"])

    def test_round_barrier_and_run_options(self):
        started, finished = [], []
        lock = Lock()
        ds, suite = (self.store.get(k,"demo") for k in ("datasets","suites"))
        def agent(req):
            with lock:
                started.append((req["repetition"],len(finished)))
            time.sleep(.01)
            with lock:
                finished.append(req["repetition"])
            return {"answer":"done"}
        rows = []
        options = engine.options_for({"executor":"http","repeats":2,"schedule":"rounds","workers":2})
        engine.run(ds,suite,options,rows.append,agent=agent)
        self.assertEqual(len(rows),6)
        self.assertTrue(all(n>=3 for rep,n in started if rep==2))
        with self.assertRaises(ValueError):
            engine.options_for({"workers":True})

    def test_png_pixel_score_and_dimensions(self):
        try:
            from PIL import Image
        except ImportError:
            self.skipTest("optional Pillow not installed")

        def make(size,pixels):
            out=BytesIO()
            with Image.new("RGB",size) as image:
                image.putdata(pixels)
                image.save(out,format="PNG")
            return b64encode(out.getvalue()).decode()

        ref=make((2,1),[(0,0,0),(0,0,0)])
        shot=make((2,1),[(0,0,0),(3,0,0)])
        self.assertEqual(visual.compare(shot,ref,0)["score"],.5)
        self.assertEqual(visual.compare(shot,ref,3)["score"],1)
        self.assertEqual(visual.compare(make((1,1),[(0,0,0)]),ref,3)["score"],0)
        ds=self.store.get("datasets","demo")
        ds["cases"][0]["expected"]["screenshots"]={"target.png":ref}
        ds["cases"][0]["replay"]["demo-balanced"]["screenshots"]={"actual.png":shot}
        self.store.save("datasets",ds)
        suite=self.store.get("suites","demo")
        suite["evaluators"]=[dict(id="visual",type="screenshot",phase="outcome",screenshot="actual.png",reference="target.png",threshold=.5)]
        self.store.save("suites",suite)
        r=self.run_demo(case_ids=["checklist"])
        self.assertEqual(r["summary"]["average"],.5)
        self.assertEqual(r["summary"]["pass"],1)
        self.assertEqual(r["trials"][0]["outcome"]["screenshots"]["actual.png"],shot)
        with self.assertRaises(ValueError):
            visual.png("dGV4dA==")

    def test_web_api_and_cli_share_database(self):
        env = {"agent": None, "judge": None, "plugins": {}}
        with listening(web.server(self.store, env, 0)) as base:
            def call(path, body=None, *, origin=None, headers=None):
                request = Request(base+"/"+path, data=None if body is None else json.dumps(body).encode(),
                                  headers=headers or {})
                if body is not None:
                    for k,v in (("Origin",origin or base),("Content-Type","application/json"),("X-Crucible","local")):
                        request.add_header(k,v)
                with urlopen(request,timeout=3) as r:
                    return r.status, r.read()
            self.assertIn(b"Agent Crucible",call("")[1])
            spec={"suite":"demo","case_ids":["flow"]}
            with self.assertRaises(HTTPError) as bad:
                call("api/runs",spec,origin="http://other.invalid")
            self.assertEqual(bad.exception.code,403)
            with self.assertRaises(HTTPError) as bad:
                call("api/runs",headers={"Host":"other.invalid"})
            self.assertEqual(bad.exception.code,403)
            status, r = call("api/runs", spec)
            self.assertEqual(status,202)
            run_id = json.loads(r)["id"]
            for _ in range(50):
                _, r = call("api/runs/"+run_id)
                if json.loads(r)["status"]=="complete":
                    break
                time.sleep(.03)
            self.assertEqual(json.loads(r)["summary"]["pass"],1)
            self.assertIn("process",json.loads(call("api/runs/"+run_id+"/trial/flow/1")[1]))
            groups = json.loads(call("api/datasets/demo/leaderboard")[1])
            self.assertEqual(groups[0]["rows"][0]["id"], run_id)
        cli = [sys.executable,"-m","crucible.bench","--db",self.db]
        report = subprocess.check_output(cli+["report",run_id],text=True)
        self.assertEqual(json.loads(report)["trials"][0]["case_id"],"flow")
        failed = subprocess.run(cli+["run","demo","--model","demo-fast","--fail-on-regression"],capture_output=True)
        self.assertEqual(failed.returncode,1)
