"""Local operator console; do not expose this development server to a network."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib.resources import files
from threading import Lock, Thread
from urllib.parse import urlsplit

from . import demo, schema

ASSETS = {
    "/": ("index.html", "text/html"),
    "/app.js": ("app.js", "text/javascript"),
    "/style.css": ("style.css", "text/css"),
}


def server(store, adapters, port):
    run_lock = Lock()

    class Handler(BaseHTTPRequestHandler):
        def send(self, body, status=200, mime="application/json"):
            data = (schema.encode(body) if mime == "application/json" else body).encode()
            self.send_response(status)
            self.send_header("Content-Type", mime + "; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy",
                             "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; "
                             "img-src data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
            self.end_headers()
            self.wfile.write(data)

        def read_json(self):
            if self.headers.get_content_type() != "application/json":
                raise ValueError("Content-Type must be application/json")
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= schema.MAX_JSON:
                raise ValueError("Invalid or oversized request body")
            return schema.obj(schema.decode(self.rfile.read(length)), "request")

        def do_GET(self):
            self.handle_route(False)

        def do_POST(self):
            self.handle_route(True)

        def handle_route(self, post):
            allowed = f"127.0.0.1:{self.server.server_port}"
            host = self.headers.get("Host")
            if host != allowed:
                self.send({"error": "Use the printed loopback address"}, 403)
                return
            if post and (self.headers.get("Origin") != f"http://{allowed}" or
                         self.headers.get("X-Crucible") != "local"):
                self.send({"error": "Same-origin Web requests only"}, 403)
                return
            path = urlsplit(self.path).path
            route = path.strip("/").split("/")
            try:
                if not post and path in ASSETS:
                    filename, mime = ASSETS[path]
                    self.send(files("crucible.bench").joinpath("assets", filename).read_text(encoding="utf-8"), mime=mime)
                elif not post and path == "/api/settings":
                    self.send({"http": adapters["agent"] is not None, "judge": adapters["judge"] is not None,
                               "plugins": sorted(adapters["plugins"])})
                elif path in ("/api/datasets", "/api/suites"):
                    kind = route[1]
                    if post:
                        self.send(store.save(kind, self.read_json()), 201)
                    else:
                        self.send(store.documents(kind))
                elif not post and len(route) == 3 and route[:2] in (["api", "datasets"], ["api", "suites"]):
                    self.send(store.get(route[1], schema.key(route[2])))
                elif not post and len(route) == 4 and route[:2] == ["api", "datasets"] and route[3] == "leaderboard":
                    self.send(store.leaderboard(schema.key(route[2])))
                elif path == "/api/runs":
                    if not post:
                        self.send(store.history())
                    else:
                        raw = self.read_json()
                        if not run_lock.acquire(blocking=False):
                            self.send({"error": "A Web run is already in progress"}, 409)
                            return
                        try:
                            job = store.start(schema.key(raw.get("suite")), raw, http=adapters["agent"] is not None)
                            Thread(target=self.execute, args=(job,), daemon=False).start()
                        except BaseException:
                            run_lock.release()
                            raise
                        self.send({"id": job[0]}, 202)
                elif not post and len(route) == 3 and route[:2] == ["api", "runs"]:
                    self.send(store.report(schema.key(route[2]), compact=True))
                elif not post and len(route) == 6 and route[:2] == ["api", "runs"] and route[3] == "trial":
                    self.send(store.trial(schema.key(route[2]), schema.key(route[4]),
                                          schema.integer(int(route[5]), 1, 50, "repetition")))
                elif post and len(route) == 4 and route[:2] == ["api", "runs"] and route[3] == "review":
                    data = self.read_json()
                    self.send(store.review(schema.key(route[2]), schema.key(data.get("case")),
                                           schema.integer(data.get("repetition"), 1, 50, "repetition"),
                                           schema.key(data.get("evaluator")), data.get("score"), data.get("note", "")))
                elif post and path == "/api/compare":
                    data = self.read_json()
                    ids = [schema.key(v) for v in schema.items(data.get("ids"), "run ids", 50)]
                    self.send(store.compare(schema.key(data.get("dataset")), ids))
                else:
                    self.send({"error": "Route not found"}, 404)
            except KeyError as exc:
                self.send({"error": str(exc)}, 404)
            except (ValueError, TypeError) as exc:
                self.send({"error": str(exc)}, 400)
            except (BrokenPipeError, ConnectionResetError):
                return
            except Exception:
                self.log_error("Unexpected internal error")
                self.send({"error": "Internal benchmark error"}, 500)

        def execute(self, job):
            try:
                store.execute(job, **adapters)
            finally:
                run_lock.release()

    return ThreadingHTTPServer(("127.0.0.1", port), Handler)


def serve(store, adapters, port):
    demo.seed(store)
    with server(store, adapters, port) as http:
        print(f"Agent Crucible: http://127.0.0.1:{http.server_port}", flush=True)
        try:
            http.serve_forever()
        except KeyboardInterrupt:
            pass
