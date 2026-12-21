"""Explicit, operator-configured JSON ports for agents, judges and local scorers."""
from importlib import import_module
import os
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from .schema import decode, encode, MAX_JSON, key


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def endpoint(role):
    url = os.getenv(f"CRUCIBLE_{role}_URL")
    if not url:
        return None
    p = urlsplit(url)
    if ((p.scheme != "https" and not (p.scheme == "http" and p.hostname in ("127.0.0.1", "::1"))) or
            not p.hostname or p.username is not None or p.password is not None or p.fragment or p.query):
        raise ValueError(f"{role} URL must be HTTPS or HTTP on numeric loopback, without credentials, query, or fragment")
    token = os.getenv(f"CRUCIBLE_{role}_TOKEN")

    def invoke(payload):
        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        data = encode(payload).encode()
        if len(data) > MAX_JSON:
            raise ValueError(f"{role} request exceeds 2 MB")
        try:
            with build_opener(NoRedirect()).open(Request(url, data, headers), timeout=30) as response:
                return decode(response.read(MAX_JSON + 1))
        except (URLError, TimeoutError, ValueError) as exc:
            raise ValueError(f"{role} endpoint failed or returned invalid JSON") from exc

    return invoke


def plugins(specs):
    """Only the local operator may import trusted Python modules at startup."""
    out = {}
    for spec in specs:
        name, sep, module = spec.partition("=")
        path, colon, func = module.partition(":")
        if not sep or not colon or not path or not func or key(name, "plugin id") in out:
            raise ValueError("Use unique --plugin NAME=MODULE:FUNCTION")
        target = getattr(import_module(path), func)
        if not callable(target):
            raise ValueError("Plugin must be callable")
        out[name] = target
    return out


def load(specs):
    return dict(agent=endpoint("AGENT"), judge=endpoint("JUDGE"), plugins=plugins(specs))
