# The terminals' keeper on a server: what src/daemon/ptyd.js is on this computer, with
# nothing to install. Maeve sends this file over ssh and python3 runs it (3.6 or later).
#
# It runs twice: as a bridge, which lives as long as the ssh connection and passes bytes
# between it and a socket; and as the keeper behind that socket, which owns the PTYs and
# stays when the connection drops. Messages are JSON lines, as in ptyd.js. Every piece of
# output says where in the terminal's output it ends ("at"), so that after a drop only
# what was missed is sent again.
import base64, codecs, errno, fcntl, json, os, re, select, signal, socket, struct, subprocess, sys, termios, time

PROTOCOL = 2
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
        self.clients, self.said = set(), []


panes, clients, ended, later = {}, {}, set(), []
jobs = {}           # pid -> (what to do when it ends, its output, its errors, when it is too late)
gpus = {"at": 0, "text": ""}
BIN = os.path.join(DIR, "bin")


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
            if os.path.exists(os.path.join(BIN, "maeve")):
                env.update(MAEVE_SURFACE=m["id"], MAEVE_KEEPER=SOCK, PATH=BIN + ":" + env.get("PATH", "/usr/local/bin:/usr/bin:/bin"),
                           MAEVE_CLAUDE_SETTINGS=os.path.join(BIN, "claude-settings.json"))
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
    if isinstance(m.get("run"), str) and m["run"]:
        run = m["run"].encode("utf-8", "replace") + b"\r"
        later.append((time.time() + 0.3, lambda: p.input.extend(run)))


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
    for s in p.said:
        c.tell(**s)
    p.said = []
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
    c.tell(ev="hello", protocol=PROTOCOL, bin=BIN, pid=os.getpid(), home=HOME, panes=sorted(panes), ended=sorted(ended))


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


def op_bin(c, m):
    """Programs for the terminals' PATH: maeve, and claude with hooks."""
    os.makedirs(BIN, 0o700, exist_ok=True)
    for name, text in m["files"].items():
        to = os.path.join(BIN, os.path.basename(name))
        with open(to + ".new", "w") as f:
            f.write(text)
        os.chmod(to + ".new", 0o700)
        os.replace(to + ".new", to)


def op_said(c, m):
    """From `maeve` in a terminal here (src/remote/maeve.py)."""
    p = panes.get(m["id"])
    if p:
        s = dict({k: m[k] for k in ("event", "argv") if k in m}, ev="said", id=p.id, t=int(time.time() * 1000))
        for other in p.clients:
            other.tell(**s)
        if not p.clients:
            p.said = (p.said + [s])[-30:]
    c.tell(ev="ok")


def op_gone(c, m):
    """Maeve knows that this terminal has ended."""
    ended.discard(m["id"])


def start(argv, then, cwd=None, env=None, limit=30):
    import tempfile
    out, err = tempfile.TemporaryFile(), tempfile.TemporaryFile()
    try:
        p = subprocess.Popen(argv, cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=out, stderr=err, start_new_session=True)
    except OSError as e:
        return then(127, b"", str(e).encode())
    p.returncode = 0  # the main loop waits for it, not subprocess
    jobs[p.pid] = (then, out, err, time.time() + limit)


def finish(pid, status):
    then, out, err, _ = jobs.pop(pid)
    texts = []
    for f in (out, err):
        f.seek(0)
        texts.append(f.read((8 << 20) + 1))
        f.close()
    then(os.WEXITSTATUS(status) if os.WIFEXITED(status) else 1, *texts)


def op_exec(c, m):
    def then(code, out, err):
        if len(out) > 8 << 20:
            code, out, err = 1, b"", b"too much output"
        c.tell(ev="exec", n=m["n"], code=code, out=out.decode("utf-8", "replace"), err=err[-4000:].decode("utf-8", "replace"))
    start(m["argv"], then, os.path.expanduser(m.get("cwd") or "~"), dict(os.environ, GIT_OPTIONAL_LOCKS="0", GIT_TERMINAL_PROMPT="0", LC_ALL="C.UTF-8"), m.get("limit") or 30)


def number(name):
    try:
        with open(name) as f:
            return float(f.read())
    except (OSError, ValueError):
        return None


def temperature():
    top = "/sys/class/hwmon"
    try:
        for h in os.listdir(top):
            with open(os.path.join(top, h, "name")) as f:
                if f.read().strip() in ("k10temp", "coretemp", "zenpower", "cpu_thermal"):
                    return number(os.path.join(top, h, "temp1_input"))
    except OSError:
        pass
    return None


def op_sys(c, m):
    """Counters since boot, per core: [busy, all]. The other side takes the difference."""
    cores, mem, model, real = [], {}, "", set()
    try:
        with open("/proc/stat") as f:
            for line in f:
                x = line.split()
                if x and re.match(r"cpu\d", x[0]):
                    n = [int(v) for v in x[1:9]]
                    cores.append([sum(n) - n[3] - n[4], sum(n)])
        with open("/proc/meminfo") as f:
            for line in f:
                k, v = line.split(":")
                mem[k] = int(v.split()[0]) * 1024
        with open("/proc/cpuinfo") as f:
            info = f.read()
            model = (re.search(r"model name\s*: (.*)", info) or [0, ""])[1]
            for block in info.split("\n\n"):
                core = re.search(r"^core id\s*:\s*(\d+)", block, re.M)
                if core:
                    real.add(((re.search(r"^physical id\s*:\s*(\d+)", block, re.M) or [0, "0"])[1], core[1]))
    except (OSError, ValueError):
        pass
    if m.get("gpu") and time.time() - gpus["at"] > (4 if gpus["text"] else 60):
        gpus["at"] = time.time()
        start(["nvidia-smi", "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu", "--format=csv,noheader,nounits"],
              lambda code, out, err: gpus.update(text="" if code else out.decode("utf-8", "replace")), limit=10)
    t = temperature()
    c.tell(ev="sys", cores=cores, real=len(real) or None, model=model, total=mem.get("MemTotal"), free=mem.get("MemAvailable", mem.get("MemFree")),
           temp=t and t / 1000, gpus=gpus["text"])


def origin(d):
    """The repository a folder is in: (its top, the origin's address, whether it has GitHub workflows)."""
    while not os.path.exists(os.path.join(d, ".git")):
        if d == os.path.dirname(d):
            return None, None, False
        d = os.path.dirname(d)
    g = os.path.join(d, ".git")
    url = None
    try:
        if os.path.isfile(g):  # a worktree: the config is in the main one
            with open(g) as f:
                g = os.path.join(d, f.read().strip()[len("gitdir: "):])
            with open(os.path.join(g, "commondir")) as f:
                g = os.path.join(g, f.read().strip())
        with open(os.path.join(g, "config")) as f:
            url = (re.search(r'\[remote "origin"\][^\[]*?\n\s*url\s*=\s*(\S+)', f.read()) or [0, None])[1]
    except OSError:
        pass
    flows = os.path.join(d, ".github", "workflows")
    return d, url, os.path.isdir(flows) and any(re.search(r"\.ya?ml$", f) for f in os.listdir(flows))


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
        ports = {}
        for pid in mine:
            if pid in line_of:
                lines.append(line_of[pid][:2000])
            try:
                for fd in os.listdir("/proc/%d/fd" % pid):
                    link = os.readlink("/proc/%d/fd/%s" % (pid, fd))
                    if link.startswith("socket:[") and link[8:-1] in listening:
                        ports.setdefault(pid, []).append(listening[link[8:-1]])
            except OSError:
                pass
        try:
            p.cwd = os.readlink("/proc/%d/cwd" % p.pid)
        except OSError:
            pass
        out[p.id] = {"pid": p.pid, "cwd": p.cwd, "ports": ports, "branch": branch(p.cwd)}
        out[p.id]["root"], out[p.id]["origin"], out[p.id]["flows"] = origin(p.cwd)
    c.tell(ev="info", ps="\n".join(lines), panes=out)


OPS = {"hello": op_hello, "spawn": op_spawn, "attach": op_attach, "write": op_write, "resize": op_resize,
       "hangup": op_hangup, "put": op_put, "info": op_info, "bin": op_bin, "said": op_said, "exec": op_exec, "sys": op_sys, "gone": op_gone}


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
        ended.add(p.id)  # until Maeve says it knows: a client may be a connection that is dead already
        for c in p.clients:
            c.tell(ev="exit", id=p.id)
        return
    p.kept += d
    p.total += len(d)
    if len(p.kept) > KEEP + (KEEP >> 2):
        cut = p.kept.find(b"\n", len(p.kept) - KEEP) + 1 or len(p.kept) - KEEP
        del p.kept[:cut]
    text = p.decoder.decode(d)
    for c in p.clients:
        c.tell(ev="data", id=p.id, data=text, at=p.total - len(p.decoder.getstate()[0]))


def safely(fn, *args):
    """What was put off, like a message, must not end everybody's terminals."""
    try:
        fn(*args)
    except Exception:
        pass


def keeper(server):
    idle = time.time()
    while True:
        now = time.time()
        for x in [x for x in later if x[0] <= now]:
            later.remove(x)
            safely(x[1])
        for c in [c for c in clients.values() if c.out and now - c.moved > STALLED]:
            drop(c)
        if panes or clients:
            idle = now
        elif now - idle > (86400 if ended else 5):
            break
        while True:  # shells that are gone
            try:
                pid, status = os.waitpid(-1, os.WNOHANG)
                if pid == 0:
                    break
                if pid in jobs:
                    safely(finish, pid, status)
            except OSError:
                break
        for pid, job in jobs.items():
            if now > job[3]:
                try:
                    os.killpg(pid, signal.SIGKILL)
                except OSError:
                    pass
        poll = select.poll()
        poll.register(server, select.POLLIN)
        by_fd = {}
        for fd, c in clients.items():
            poll.register(fd, select.POLLIN | (select.POLLOUT if c.out else 0))
        for p in panes.values():
            by_fd[p.fd] = p
            full = any(len(c.out) > QUEUE for c in p.clients)
            poll.register(p.fd, (0 if full else select.POLLIN) | (select.POLLOUT if p.input else 0))
        for fd, ev in poll.poll(30 if later or jobs else 1000):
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
