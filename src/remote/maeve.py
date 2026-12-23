#!/usr/bin/env python3
# `maeve` on a server: passes Claude Code's hooks, and the commands that say something in
# the sidebar, to the Maeve this terminal is shown in. Written there by keeper.py.
import json, os, socket, sys

SAYS = ("notify", "set-status", "clear-status", "set-progress", "clear-progress", "log")


def main():
    args, surface = sys.argv[1:], os.environ.get("MAEVE_SURFACE")
    if not surface:
        sys.exit("maeve: not running inside a Maeve terminal")
    if args[:1] == ["claude-hook"]:
        event = json.load(sys.stdin)
        event["maeve_transcript"] = os.path.exists(event.get("transcript_path") or "")
        # the parts that are used: a tool's output can be large
        keep = ("hook_event_name", "session_id", "reason", "last_assistant_message", "message", "notification_type", "maeve_transcript")
        msg = {"event": {k: v[:4000] if isinstance(v, str) else v for k, v in event.items() if k in keep}}
    elif args and args[0] in SAYS:
        msg = {"argv": args}
    else:
        sys.exit("On a server, maeve has: " + ", ".join(SAYS))
    s = socket.socket(socket.AF_UNIX)
    s.settimeout(3)
    s.connect(os.environ["MAEVE_KEEPER"])
    s.sendall(json.dumps(dict(msg, op="said", id=surface)).encode() + b"\n")
    s.shutdown(socket.SHUT_WR)
    s.recv(1)


try:
    main()
except (OSError, ValueError) as e:
    if sys.argv[1:2] != ["claude-hook"]:  # a hook must never get in Claude's way
        sys.exit("maeve: %s" % e)
