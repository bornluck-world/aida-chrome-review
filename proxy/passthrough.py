"""
Stop intercepting a host once a client has refused the proxy's certificate.

Loaded into mitmdump by `capture.mjs`. It is the answer for a program that is
already running and cannot be relaunched: one that keeps its own trust store
(Node, Python `requests`, Git's curl, some Electron apps) or pins its
certificate refuses the interception certificate, and without this every call
it makes fails for as long as the capture lasts.

The first handshake to a host is still lost — it is how the refusal is learned —
and every later connection to that host is forwarded encrypted and unmodified,
so the program works and its traffic to that host is simply not recorded. The
hosts are written, one per line, to the file named by `aida_passthrough`, so
`capture.mjs status` can say what was not decrypted.

Keyed by host, not by process: local redirect mode does not reliably say which
process a connection came from, so another program talking to the same host is
passed through too.
"""

import logging

from mitmproxy import ctx, tls


def _host(context):
    sni = context.client.sni
    if sni:
        return sni
    address = context.server.address
    return address[0] if address else None


class Passthrough:
    def __init__(self):
        self.hosts = set()

    def load(self, loader):
        loader.add_option(
            "aida_passthrough", str, "",
            "File the passed-through hosts are appended to, one per line.",
        )

    def tls_clienthello(self, data: tls.ClientHelloData):
        host = data.client_hello.sni or _host(data.context)
        if host in self.hosts:
            data.ignore_connection = True

    def tls_failed_client(self, data: tls.TlsData):
        host = _host(data.context)
        if not host or host in self.hosts:
            return
        self.hosts.add(host)
        logging.warning(
            f"[aida] {host} refused the capture certificate ({data.conn.error}); "
            "passing it through untouched from now on"
        )
        path = ctx.options.aida_passthrough
        if path:
            with open(path, "a", encoding="utf-8") as out:
                out.write(f"{host}\n")


addons = [Passthrough()]
