"""Serve the built site at root and at a GitHub Pages-like subpath."""
import http.server
import os
from pathlib import Path


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, _format, *args):
        pass

    def translate_path(self, path):
        if path == "/treasure-coast":
            path = "/treasure-coast/"
        if path.startswith("/treasure-coast/"):
            path = path[len("/treasure-coast"):]
        return super().translate_path(path)


class Server(http.server.ThreadingHTTPServer):
    request_queue_size = 64


if __name__ == "__main__":
    os.chdir(Path(__file__).resolve().parent.parent / "dist")
    Server(("127.0.0.1", 4320), Handler).serve_forever()
