# The terminals' keeper on a server: what src/daemon/ptyd.js is on this computer, with
# nothing to install. Maeve sends this file over ssh and python3 runs it (3.6 or later).
#
# It runs twice: as a bridge, which lives as long as the ssh connection and passes bytes
# between it and a socket; and as the keeper behind that socket, which owns the PTYs and
# stays when the connection drops. Messages are JSON lines, as in ptyd.js. Every piece of
# output says where in the terminal's output it ends ("at"), so that after a drop only
# what was missed is sent again.
import base64, codecs, errno, fcntl, json, os, re, select, signal, socket, struct, subprocess, sys, termios, time

PROTOCOL = 1
KEEP = 2 << 20      # output kept per terminal, in bytes
QUEUE = 1 << 20     # a client this far behind makes the programs wait for it...
STALLED = 20        # ...but only for so long, in seconds
HOME = os.path.expanduser("~")
DIR = os.environ.get("MAEVE_REMOTE_DIR") or os.path.join(os.environ.get("XDG_CACHE_HOME") or os.path.join(HOME, ".cache"), "maeve")
SOCK = os.path.join(DIR, "terminals-%d.sock" % PROTOCOL)


class Client:
    def __init__(self, conn):
        self.conn, self.buf, self.out, self.moved = conn, b"", bytearray(), time.time()
        self.puts = {}

    def tell(self, **msg):
        if not self.out:
            self.moved = time.time()
        self.out += json.dumps(msg).encode() + b"\n"


class Pane:
    def __init__(self, id, pid, fd, cwd, size):
        self.id, self.pid, self.fd, self.cwd, self.size = id, pid, fd, cwd, size
        self.kept, self.total, self.input = bytearray(), 0, bytearray()
        self.decoder = codecs.getincrementaldecoder("utf-8")("replace")
        self.clients = set()


panes, clients, ended, later = {}, {}, set(), []


def set_size(fd, cols, rows):
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
    except OSError:
        pass


def shell():
    import pwd
    try:
        sh = pwd.getpwuid(os.getuid()).pw_shell
    except KeyError:
        sh = ""
    return sh if sh and os.access(sh, os.X_OK) else "/bin/sh"


def op_spawn(c, m):
    if m["id"] in panes:
        return op_attach(c, m)
    cols, rows = max(int(m.get("cols") or 80), 2), max(int(m.get("rows") or 24), 1)
    cwd = os.path.expanduser(m.get("cwd") or "~")
    if not os.path.isdir(cwd):
        cwd = HOME
    sh = shell()
    import pty
    pid, fd = pty.fork()
    if pid == 0:
        try:
            for s in (signal.SIGHUP, signal.SIGPIPE, signal.SIGTERM, signal.SIGINT):
                signal.signal(s, signal.SIG_DFL)
            os.chdir(cwd)
            env = {k: v for k, v in os.environ.items() if k not in ("MAEVE_REMOTE_DIR", "SSH_TTY")}
            env.update(TERM="xterm-256color", COLORTERM="truecolor", TERM_PROGRAM="maeve", PWD=cwd, SHELL=sh)
            set_size(0, cols, rows)
            os.execve(sh, ["-" + os.path.basename(sh)], env)
        finally:
            os._exit(127)
    set_size(fd, cols, rows)
    fcntl.fcntl(fd, fcntl.F_SETFL, fcntl.fcntl(fd, fcntl.F_GETFL) | os.O_NONBLOCK)
    p = panes[m["id"]] = Pane(m["id"], pid, fd, cwd, (cols, rows))
    ended.discard(m["id"])
    p.clients.add(c)
    c.tell(ev="started", id=p.id, pid=pid)
    if m.get("run"):
        later.append((time.time() + 0.3, lambda: p.input.extend(m["run"].encode() + b"\r")))


def op_attach(c, m):
    p = panes.get(m["id"])
    if not p:
        return c.tell(ev="exit", id=m["id"])
    shown = p.total - len(p.decoder.getstate()[0])
    start, since = p.total - len(p.kept), m.get("from")
    missed = isinstance(since, int) and start <= since <= shown
    c.tell(ev="started", id=p.id, pid=p.pid, resumed=True)
    data = bytes(p.kept[(since if missed else start) - start:shown - start]).decode("utf-8", "replace")
    c.tell(ev="data", id=p.id, data=data, at=shown, replay=not missed)
    p.clients.add(c)
    cols, rows = m.get("cols"), m.get("rows")
    if cols and rows and not missed:
        # full-screen programs draw themselves again when the size changes
        set_size(p.fd, cols, max(rows - 1, 1))
        p.size = None
        later.append((time.time() + 0.15, lambda: op_resize(c, m)))
    elif cols and rows:
        op_resize(c, m)


def op_resize(c, m):
    p = panes.get(m["id"])
    size = (max(int(m["cols"]), 2), max(int(m["rows"]), 1))
    if p and p.size != size:
        p.size = size
        set_size(p.fd, *size)


def op_write(c, m):
    if m["id"] in panes:
        panes[m["id"]].input.extend(m["data"].encode())


def op_hangup(c, m):
    p = panes.get(m["id"])
    if not p:
        return c.tell(ev="exit", id=m["id"])
    try:
        os.killpg(p.pid, signal.SIGHUP)
    except OSError:
        pass
    try:
        os.kill(p.pid, signal.SIGHUP)
    except OSError:
        pass


def op_hello(c, m):
    c.tell(ev="hello", protocol=PROTOCOL, pid=os.getpid(), home=HOME, panes=sorted(panes), ended=sorted(ended))


def op_put(c, m):
    """A file from the other side, in pieces."""
    f = c.puts.get(m["n"])
    try:
        if not f:
            import tempfile
            top = os.path.join(DIR, "files")
            os.makedirs(top, 0o700, exist_ok=True)
            name = re.sub(r"[^\w.-]", "_", os.path.basename(m["name"])).lstrip(".")[-80:] or "file"
            f = c.puts[m["n"]] = open(os.path.join(tempfile.mkdtemp(prefix="f-", dir=top), name), "wb")
        f.write(base64.b64decode(m["data"]))
        if m.get("last"):
            c.puts.pop(m["n"]).close()
            c.tell(ev="put", n=m["n"], path=f.name)
    except OSError as e:
        c.puts.pop(m["n"], None)
        c.tell(ev="put", n=m["n"], error=str(e))


def branch(d):
    while True:
        g = os.path.join(d, ".git")
        try:
            if os.path.isfile(g):
                with open(g) as f:
                    g = os.path.join(d, f.read().strip()[len("gitdir: "):])
            if os.path.isdir(g):
                with open(os.path.join(g, "HEAD")) as f:
                    h = f.read().strip()
                return h[len("ref: refs/heads/"):] if h.startswith("ref:") else h[:8]
        except OSError:
            return None
        if d == os.path.dirname(d):
            return None
        d = os.path.dirname(d)


def op_info(c, m):
    """What runs in the terminals: ps lines, and each one's folder, ports and branch."""
    try:
        ps = subprocess.run(["ps", "-A", "-ww", "-o", "pid=,ppid=,pgid=,tpgid=,args="], stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, timeout=4).stdout.decode("utf-8", "replace").splitlines()
    except (OSError, subprocess.SubprocessError):
        ps = []
    kids, line_of = {}, {}
    for line in ps:
        x = line.split(None, 4)
        if len(x) == 5:
            line_of[int(x[0])] = line
            kids.setdefault(int(x[1]), []).append(int(x[0]))
    listening = {}
    for name in ("/proc/net/tcp", "/proc/net/tcp6"):
        try:
            with open(name) as f:
                for line in f.read().splitlines()[1:]:
                    x = line.split()
                    if len(x) > 9 and x[3] == "0A":
                        listening[x[9]] = int(x[1].rsplit(":", 1)[1], 16)
        except OSError:
            pass
    lines, out = [], {}
    for p in panes.values():
        if c not in p.clients:
            continue
        mine = [p.pid]
        for pid in mine:
            mine += kids.get(pid, [])
        ports = set()
        for pid in mine:
            if pid in line_of:
                lines.append(line_of[pid][:2000])
            try:
                for fd in os.listdir("/proc/%d/fd" % pid):
                    link = os.readlink("/proc/%d/fd/%s" % (pid, fd))
                    if link.startswith("socket:[") and link[8:-1] in listening:
                        ports.add(listening[link[8:-1]])
            except OSError:
                pass
        try:
            p.cwd = os.readlink("/proc/%d/cwd" % p.pid)
        except OSError:
            pass
        out[p.id] = {"pid": p.pid, "cwd": p.cwd, "ports": sorted(ports), "branch": branch(p.cwd)}
    c.tell(ev="info", ps="\n".join(lines), panes=out)


OPS = {"hello": op_hello, "spawn": op_spawn, "attach": op_attach, "write": op_write, "resize": op_resize,
       "hangup": op_hangup, "put": op_put, "info": op_info}


def drop(c):
    clients.pop(c.conn.fileno(), None)
    c.conn.close()
    for f in c.puts.values():
        f.close()
    for p in panes.values():
        p.clients.discard(c)


def read_client(c):
    try:
        d = c.conn.recv(1 << 16)
    except OSError as e:
        if e.errno in (errno.EAGAIN, errno.EINTR):
            return
        d = b""
    if not d:
        return drop(c)
    lines = (c.buf + d).split(b"\n")
    c.buf = lines.pop()
    for line in lines:
        try:
            m = json.loads(line.decode("utf-8", "replace"))
            OPS[m["op"]](c, m)
        except Exception as e:  # one bad message must not end everybody's terminals
            c.tell(ev="error", message="%s: %s" % (type(e).__name__, e))


def read_pane(p):
    try:
        d = os.read(p.fd, 1 << 16)
    except OSError as e:
        if e.errno in (errno.EAGAIN, errno.EINTR):
            return
        d = b""  # EIO: the last program that had it open is gone
    if not d:
        os.close(p.fd)
        del panes[p.id]
        try:
            os.waitpid(p.pid, os.WNOHANG)
        except OSError:
            pass
        for c in p.clients:
            c.tell(ev="exit", id=p.id)
        if not p.clients:
            ended.add(p.id)
        return
    p.kept += d
    p.total += len(d)
    if len(p.kept) > KEEP + (KEEP >> 2):
        cut = p.kept.find(b"\n", len(p.kept) - KEEP) + 1 or len(p.kept) - KEEP
        del p.kept[:cut]
    text = p.decoder.decode(d)
    for c in p.clients:
        c.tell(ev="data", id=p.id, data=text, at=p.total - len(p.decoder.getstate()[0]))


def keeper(server):
    idle = time.time()
    while True:
        now = time.time()
        for x in [x for x in later if x[0] <= now]:
            later.remove(x)
            x[1]()
        for c in [c for c in clients.values() if c.out and now - c.moved > STALLED]:
            drop(c)
        if panes or clients:
            idle = now
        elif now - idle > (86400 if ended else 5):
            break
        while True:  # shells that are gone
            try:
                if os.waitpid(-1, os.WNOHANG)[0] == 0:
                    break
            except OSError:
                break
        poll = select.poll()
        poll.register(server, select.POLLIN)
        by_fd = {}
        for fd, c in clients.items():
            poll.register(fd, select.POLLIN | (select.POLLOUT if c.out else 0))
        for p in panes.values():
            by_fd[p.fd] = p
            full = any(len(c.out) > QUEUE for c in p.clients)
            poll.register(p.fd, (0 if full else select.POLLIN) | (select.POLLOUT if p.input else 0))
        for fd, ev in poll.poll(30 if later else 1000):
            if fd == server.fileno():
                conn = server.accept()[0]
                conn.setblocking(False)
                clients[conn.fileno()] = Client(conn)
            elif fd in clients:
                c = clients[fd]
                if ev & select.POLLOUT:
                    try:
                        del c.out[:c.conn.send(bytes(c.out[:1 << 16]))]
                        c.moved = time.time()
                    except OSError:
                        drop(c)
                        continue
                if ev & (select.POLLIN | select.POLLHUP | select.POLLERR):
                    read_client(c)
            elif fd in by_fd and by_fd[fd].id in panes:
                p = by_fd[fd]
                if ev & select.POLLOUT and p.input:
                    try:
                        del p.input[:os.write(p.fd, bytes(p.input[:4096]))]
                    except OSError:
                        p.input.clear()
                if ev & (select.POLLIN | select.POLLHUP | select.POLLERR):
                    read_pane(p)
    try:
        os.unlink(SOCK)
    except OSError:
        pass


def connect():
    s = socket.socket(socket.AF_UNIX)
    try:
        s.connect(SOCK)
        return s
    except OSError:
        s.close()
        return None


def start_keeper():
    os.makedirs(DIR, 0o700, exist_ok=True)
    lock = open(os.path.join(DIR, "lock"), "w")
    fcntl.flock(lock, fcntl.LOCK_EX)  # two connections at once start one keeper
    s = connect()
    if s:
        return s
    if os.path.exists(SOCK):
        os.unlink(SOCK)
    old = os.umask(0o077)
    server = socket.socket(socket.AF_UNIX)
    server.bind(SOCK)
    server.listen(16)
    os.umask(old)
    if os.fork() == 0:
        os.setsid()
        if os.fork():
            os._exit(0)
        null = os.open(os.devnull, os.O_RDWR)
        for fd in (0, 1, 2):
            os.dup2(null, fd)
        lock.close()
        os.chdir("/")
        for s in (signal.SIGHUP, signal.SIGPIPE, signal.SIGINT):
            signal.signal(s, signal.SIG_IGN)
        try:
            keeper(server)
        finally:
            os._exit(0)
    os.wait()
    server.close()
    return connect()


def bridge():
    s = connect() or start_keeper()
    os.write(1, b'{"ev":"bridge"}\n')  # nothing more was sent until now: no input is lost
    while True:
        for fd in select.select([0, s], [], [])[0]:
            d = os.read(0, 1 << 16) if fd == 0 else s.recv(1 << 16)
            if not d:
                return
            if fd == 0:
                s.sendall(d)
            while fd != 0 and d:
                d = d[os.write(1, d):]


bridge()
