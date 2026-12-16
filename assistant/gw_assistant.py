#!/usr/bin/env python3
"""
GW Local Assistant - a Claude-style coding/admin helper that runs on your own
computer with a local model (Nemotron via Ollama or LM Studio). No tokens, no
account, nothing leaves your machine.

What it can do (each step that changes something asks you first):
  - read, search and list files in your work folder
  - write new files and edit existing ones
  - run terminal commands
  - remember notes between chats (saved in ~/.gw-assistant/NOTES.md)
  - keeps your chats (in ~/.gw-assistant/chats) so you can go back to them

Start it:
  python3 gw_assistant.py                 browser chat at http://127.0.0.1:8765
                                          (also usable from the staff-only Assistant tab
                                          on the Golden's Wasteland hub website)
  python3 gw_assistant.py --cli           chat in the terminal instead
  python3 gw_assistant.py --folder ~/GW   work in a specific folder
  python3 gw_assistant.py --model nemotron-3-nano   pick the model by name
  python3 gw_assistant.py --auto          don't ask before writes/commands (careful)

Only needs Python 3.9+ (built in on macOS with Xcode tools). No pip installs.
"""

import argparse
import fnmatch
import json
import os
import re
import secrets
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

VERSION = "1.2.0"
MAX_TOOL_OUTPUT = 12000       # characters of a tool result sent back to the model
MAX_HISTORY_CHARS = 60000     # rough context budget before old turns get trimmed (set from --context)
MAX_NOTES_CHARS = 5000        # NOTES.md beyond this is left for the model to read with read_knowledge
MAX_STEPS = 25                # tool calls per request before it stops and asks you

KNOWN_SERVERS = [
    ("Ollama", "http://127.0.0.1:11434/v1"),
    ("LM Studio", "http://127.0.0.1:1234/v1"),
    ("llama.cpp", "http://127.0.0.1:8080/v1"),
]

# --------------------------------------------------------------------------
# Talking to the local model (OpenAI-compatible /v1/chat/completions)
# --------------------------------------------------------------------------

def http_json(url, payload=None, timeout=600):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"},
                                 method="POST" if data else "GET")
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8", "replace"))


def list_models(base):
    try:
        out = http_json(base + "/models", timeout=4)
        return [m.get("id") for m in out.get("data", []) if m.get("id")]
    except Exception:
        return None


def find_server(base_url, model):
    """Return (base_url, model, server_name). Auto-detects Ollama / LM Studio."""
    candidates = [("custom", base_url.rstrip("/"))] if base_url else KNOWN_SERVERS
    for name, base in candidates:
        models = list_models(base)
        if models is None:
            continue
        if model:
            return base, model, name
        pick = next((m for m in models if "nemotron" in m.lower()), None) or (models[0] if models else None)
        if pick:
            return base, pick, name
        raise SystemExit(f"{name} is running at {base} but has no models loaded. "
                         "Load Nemotron there first (see README).")
    raise SystemExit("Couldn't reach a local model server. Start Ollama (ollama serve) or "
                     "LM Studio's server (Developer tab > Start Server), then run this again.\n"
                     "Or pass --url http://host:port/v1")


class Model:
    def __init__(self, base, name, temperature=0.3, ollama=False, context=0):
        self.base, self.name, self.temperature = base, name, temperature
        self.native_tools = True   # flips to False if the server/model can't do tool calls
        self.ollama = ollama       # use Ollama's own /api/chat, which lets us set the context size
        self.context = context     # tokens; 0 = server default

    def chat(self, messages, tools):
        if self.ollama:
            return self.chat_ollama(messages, tools)
        payload = {"model": self.name, "messages": messages, "temperature": self.temperature,
                   "stream": False}
        if self.native_tools:
            payload["tools"] = tools
        try:
            out = http_json(self.base + "/chat/completions", payload)
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", "replace")
            if self.native_tools and e.code in (400, 422, 500) and "tool" in body.lower():
                self.native_tools = False      # fall back to text tool calls
                return self.chat(messages, tools)
            raise RuntimeError(f"Model server error {e.code}: {body[:400]}")
        msg = out["choices"][0]["message"]
        return msg

    def chat_ollama(self, messages, tools):
        root = re.sub(r"/v1/?$", "", self.base)
        msgs = []
        for m in messages:
            m = dict(m)
            if m.get("tool_calls"):
                calls = []
                for c in m["tool_calls"]:
                    fn = dict(c.get("function", {}))
                    if isinstance(fn.get("arguments"), str):
                        try:
                            fn["arguments"] = json.loads(fn["arguments"] or "{}")
                        except json.JSONDecodeError:
                            fn["arguments"] = {}
                    calls.append({"function": fn})
                m["tool_calls"] = calls
            m.pop("tool_call_id", None)
            msgs.append(m)
        payload = {"model": self.name, "messages": msgs, "stream": False,
                   "options": {"temperature": self.temperature}}
        if self.context:
            payload["options"]["num_ctx"] = self.context
        if self.native_tools:
            payload["tools"] = tools
        try:
            out = http_json(root + "/api/chat", payload)
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", "replace")
            if self.native_tools and e.code in (400, 422, 500) and "tool" in body.lower():
                self.native_tools = False
                return self.chat_ollama(messages, tools)
            raise RuntimeError(f"Ollama error {e.code}: {body[:400]}")
        msg = dict(out.get("message") or {})
        if msg.get("thinking"):
            msg["reasoning_content"] = msg.pop("thinking")
        for i, c in enumerate(msg.get("tool_calls") or []):
            c.setdefault("id", f"call_{int(time.time() * 1000)}_{i}")
            c.setdefault("type", "function")
        return msg


# --------------------------------------------------------------------------
# Tools
# --------------------------------------------------------------------------

TOOLS_SPEC = [
    ("list_dir", "List files and folders in a directory.",
     {"path": ("string", "Folder path, relative to the work folder. Use '.' for the work folder.")}, ["path"]),
    ("read_file", "Read a text file. Returns numbered lines.",
     {"path": ("string", "File path"),
      "start_line": ("integer", "First line to read (1-based, optional)"),
      "end_line": ("integer", "Last line to read (optional)")}, ["path"]),
    ("search_files", "Search file contents for text or a regex, like grep. Returns path:line: text.",
     {"pattern": ("string", "Text or regular expression to look for"),
      "path": ("string", "Folder to search in (default '.')"),
      "glob": ("string", "Only files matching this name pattern, e.g. '*.cs' (optional)")}, ["pattern"]),
    ("find_files", "Find files by name pattern, e.g. '*.xml'.",
     {"glob": ("string", "File name pattern"), "path": ("string", "Folder to search (default '.')")}, ["glob"]),
    ("write_file", "Create a file or replace its whole content. Asks the user first.",
     {"path": ("string", "File path"), "content": ("string", "Full new file content")}, ["path", "content"]),
    ("edit_file", "Replace one exact piece of text in a file with new text. old_text must appear exactly once. "
                  "Read the file first. Asks the user first.",
     {"path": ("string", "File path"), "old_text": ("string", "Exact text to replace"),
      "new_text": ("string", "Replacement text")}, ["path", "old_text", "new_text"]),
    ("run_command", "Run a shell command in the work folder and return its output. Asks the user first.",
     {"command": ("string", "The command line to run"),
      "timeout": ("integer", "Seconds before it is stopped (default 120)")}, ["command"]),
    ("search_knowledge", "Search the knowledge base (notes about Golden's Wasteland: the server, plugins, mods, "
                         "websites, rules, past incidents). Returns matching lines with their file names. "
                         "Use this before answering questions about the server or Greg's projects.",
     {"query": ("string", "Words to look for, e.g. 'offline protection' or 'mod.io id'")}, ["query"]),
    ("read_knowledge", "Read one knowledge base file by name (from the knowledge index or search results).",
     {"name": ("string", "File name, e.g. 'plugins-status.md'"),
      "start_line": ("integer", "First line to read (optional)")}, ["name"]),
    ("remember", "Save a short note that will be shown to you in every future chat "
                 "(preferences, facts about the user's server or projects).",
     {"note": ("string", "The note to save")}, ["note"]),
]


def tools_for_api():
    out = []
    for name, desc, props, req in TOOLS_SPEC:
        out.append({"type": "function", "function": {
            "name": name, "description": desc,
            "parameters": {"type": "object",
                           "properties": {k: {"type": t, "description": d} for k, (t, d) in props.items()},
                           "required": req}}})
    return out


def tools_as_text():
    lines = []
    for name, desc, props, req in TOOLS_SPEC:
        args = ", ".join(f'"{k}": {t}{"" if k in req else " (optional)"}' for k, (t, _) in props.items())
        lines.append(f"- {name}: {desc} Arguments: {{{args}}}")
    return "\n".join(lines)


SKIP_DIRS = {".git", "node_modules", "bin", "obj", "__pycache__", ".venv", ".gw-assistant", ".idea", ".vs"}
NEEDS_APPROVAL = {"write_file", "edit_file", "run_command"}


class Tools:
    def __init__(self, root, notes_path, knowledge_dir=None):
        self.root = os.path.abspath(os.path.expanduser(root))
        self.notes_path = notes_path
        self.kdir = knowledge_dir or os.path.join(os.path.dirname(notes_path), "knowledge")

    def knowledge_files(self):
        """[(name, description)] for every .md file in the knowledge folder, plus NOTES.md."""
        out = []
        if os.path.isdir(self.kdir):
            for f in sorted(os.listdir(self.kdir)):
                if not f.endswith(".md"):
                    continue
                title, desc = f, ""
                try:
                    with open(os.path.join(self.kdir, f), encoding="utf-8", errors="replace") as fh:
                        for line in fh.readlines()[:6]:
                            if line.startswith("# ") and title == f:
                                title = line[2:].strip()
                            elif line.lower().startswith("description:"):
                                desc = line.split(":", 1)[1].strip()
                except OSError:
                    continue
                out.append((f, desc or title))
        return out

    def _kpath(self, name):
        name = os.path.basename(str(name or "").strip())
        if name.upper() in ("NOTES", "NOTES.MD"):
            return self.notes_path
        if not name.endswith(".md"):
            name += ".md"
        return os.path.join(self.kdir, name)

    def search_knowledge(self, query):
        words = [w for w in re.findall(r"[\w.'-]+", str(query).lower()) if len(w) > 1]
        if not words:
            return "ERROR: give some words to search for."
        files = [self.notes_path] + [os.path.join(self.kdir, f) for f, _ in self.knowledge_files()]
        scored = []
        for path in files:
            try:
                with open(path, encoding="utf-8", errors="replace") as fh:
                    lines = fh.read().splitlines()
            except OSError:
                continue
            for n, line in enumerate(lines, 1):
                low = line.lower()
                score = sum(1 for w in words if w in low)
                if score:
                    scored.append((score, os.path.basename(path), n, line.strip()))
        if not scored:
            return "No matches. Try other words, or read_knowledge a file from the index."
        need = max(1, (len(words) + 1) // 2)
        best = sorted([x for x in scored if x[0] >= need] or scored, key=lambda x: -x[0])[:25]
        return "\n".join(f"{f}:{n}: {t[:300]}" for _, f, n, t in best)

    def read_knowledge(self, name, start_line=None):
        p = self._kpath(name)
        if not os.path.exists(p):
            names = ", ".join(f for f, _ in self.knowledge_files())
            return f"ERROR: no knowledge file '{name}'. Files: {names}"
        with open(p, encoding="utf-8", errors="replace") as f:
            lines = f.readlines()
        s = max(1, int(start_line or 1))
        body = "".join(lines[s - 1:s - 1 + 200])
        more = f"\n(more: read_knowledge with start_line={s + 200})" if len(lines) > s - 1 + 200 else ""
        return f"{os.path.basename(p)} lines {s}-{min(len(lines), s + 199)} of {len(lines)}\n{body}{more}"

    def _p(self, path):
        path = os.path.expanduser(path or ".")
        return os.path.abspath(path if os.path.isabs(path) else os.path.join(self.root, path))

    def outside(self, path):
        p = self._p(path)
        return not (p == self.root or p.startswith(self.root + os.sep))

    def _walk(self, base):
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
            for f in filenames:
                yield os.path.join(dirpath, f)

    def rel(self, p):
        r = os.path.relpath(p, self.root)
        return p if r.startswith("..") else r

    def list_dir(self, path="."):
        p = self._p(path)
        items = []
        for name in sorted(os.listdir(p)):
            full = os.path.join(p, name)
            if os.path.isdir(full):
                items.append(name + "/")
            else:
                items.append(f"{name}  ({os.path.getsize(full)} bytes)")
        return "\n".join(items) or "(empty folder)"

    def read_file(self, path, start_line=None, end_line=None):
        p = self._p(path)
        with open(p, "r", encoding="utf-8", errors="replace") as f:
            lines = f.readlines()
        s = max(1, int(start_line or 1))
        e = min(len(lines), int(end_line or len(lines)))
        body = "".join(f"{i:>5}  {lines[i-1]}" for i in range(s, e + 1))
        return f"{self.rel(p)} ({len(lines)} lines)\n{body}"

    def search_files(self, pattern, path=".", glob=None):
        try:
            rx = re.compile(pattern, re.I)
        except re.error:
            rx = re.compile(re.escape(pattern), re.I)
        hits = []
        for f in self._walk(self._p(path)):
            if glob and not fnmatch.fnmatch(os.path.basename(f), glob):
                continue
            try:
                if os.path.getsize(f) > 2_000_000:
                    continue
                with open(f, "r", encoding="utf-8", errors="strict") as fh:
                    for n, line in enumerate(fh, 1):
                        if rx.search(line):
                            hits.append(f"{self.rel(f)}:{n}: {line.rstrip()[:200]}")
                            if len(hits) >= 200:
                                return "\n".join(hits) + "\n(stopped at 200 matches)"
            except (UnicodeDecodeError, OSError):
                continue
        return "\n".join(hits) or "No matches."

    def find_files(self, glob, path="."):
        hits = [self.rel(f) for f in self._walk(self._p(path)) if fnmatch.fnmatch(os.path.basename(f), glob)]
        return "\n".join(hits[:300]) or "No files found."

    def write_file(self, path, content):
        p = self._p(path)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        existed = os.path.exists(p)
        with open(p, "w", encoding="utf-8") as f:
            f.write(content)
        return f"{'Replaced' if existed else 'Created'} {self.rel(p)} ({len(content)} chars)."

    def edit_file(self, path, old_text, new_text):
        p = self._p(path)
        with open(p, "r", encoding="utf-8") as f:
            text = f.read()
        n = text.count(old_text)
        if n == 0:
            return "ERROR: old_text was not found. Read the file again and copy the text exactly."
        if n > 1:
            return f"ERROR: old_text appears {n} times. Include more surrounding lines so it is unique."
        with open(p, "w", encoding="utf-8") as f:
            f.write(text.replace(old_text, new_text, 1))
        return f"Edited {self.rel(p)}."

    def run_command(self, command, timeout=120):
        try:
            r = subprocess.run(command, shell=True, cwd=self.root, capture_output=True, text=True,
                               timeout=int(timeout or 120))
            out = (r.stdout or "") + (("\n[stderr]\n" + r.stderr) if r.stderr else "")
            return f"exit code {r.returncode}\n{out.strip()}"
        except subprocess.TimeoutExpired:
            return f"ERROR: command did not finish in {timeout}s and was stopped."

    def remember(self, note):
        os.makedirs(os.path.dirname(self.notes_path), exist_ok=True)
        with open(self.notes_path, "a", encoding="utf-8") as f:
            f.write(f"- {note.strip()}\n")
        return "Saved to notes."

    def call(self, name, args):
        fn = getattr(self, name, None)
        if name not in {t[0] for t in TOOLS_SPEC} or fn is None:
            return f"ERROR: unknown tool '{name}'."
        allowed = {k for t in TOOLS_SPEC if t[0] == name for k in t[2]}
        args = {k: v for k, v in (args or {}).items() if k in allowed}
        try:
            out = fn(**args)
        except TypeError as e:
            return f"ERROR: bad arguments for {name}: {e}"
        except Exception as e:
            return f"ERROR: {type(e).__name__}: {e}"
        if len(out) > MAX_TOOL_OUTPUT:
            out = out[:MAX_TOOL_OUTPUT] + f"\n... (cut, {len(out) - MAX_TOOL_OUTPUT} more chars; ask for a smaller range)"
        return out


# --------------------------------------------------------------------------
# The agent loop
# --------------------------------------------------------------------------

SYSTEM_PROMPT = """You are GW Assistant, a careful, capable helper running locally on {user}'s computer.
You help with coding (C# Torch plugins, Space Engineers mods and XML, websites, scripts), server admin and
writing. Work folder: {root}  (operating system: {os})

How to work:
- Use tools to look before you answer questions about files. Never guess file contents.
- Read a file before editing it. Prefer edit_file for small changes, write_file for new files.
- Make one change at a time, then check it (read it back, or run a build/test command).
- If a tool returns ERROR, fix the cause and try again; don't repeat the same call.
- Keep replies short and plain. Lead with the answer or result. Say what you changed.
- Use Markdown: short paragraphs, bullet lists, and ``` code blocks for code.
- If the request is unclear, ask one short question instead of guessing.
- Use remember to save lasting facts or preferences the user tells you.
- For anything about Golden's Wasteland (the server, plugins, mods, websites, rules, history), look it up with
  search_knowledge or read_knowledge first. Say "I don't know" rather than guess. The notes are a snapshot and can be
  out of date; say how old a fact is when it matters.
{tool_text}
Knowledge base files (read with read_knowledge):
{kindex}

Notes (NOTES.md):
{notes}
"""

TEXT_TOOL_HELP = """
Tools: to use a tool, reply with ONLY a block like this (one per reply), then wait for the result:
```tool
{{"name": "read_file", "arguments": {{"path": "README.md"}}}}
```
Available tools:
{tools}
When you are done, reply normally with no tool block.
"""

THINK_RX = re.compile(r"<think>.*?</think>", re.S)
TOOL_BLOCK_RX = re.compile(r"```(?:tool|json)?\s*(\{.*?\})\s*```", re.S)


def split_thinking(text):
    text = text or ""
    thoughts = " ".join(t[7:-8].strip() for t in re.findall(r"<think>.*?</think>", text, re.S))
    text = THINK_RX.sub("", text)
    if "</think>" in text:   # some templates drop the opening tag
        before, text = text.split("</think>", 1)
        thoughts = (thoughts + " " + before).strip()
    return thoughts.strip(), text.strip()


def parse_text_tool_call(text):
    for m in TOOL_BLOCK_RX.finditer(text):
        try:
            obj = json.loads(m.group(1))
        except json.JSONDecodeError:
            continue
        if isinstance(obj, dict) and "name" in obj:
            return obj["name"], obj.get("arguments") or {}, text[:m.start()].strip()
    return None


class Chat:
    def __init__(self, cid=None, title="", messages=None, events=None, created=None, updated=None):
        self.id = cid or time.strftime("%Y%m%d-%H%M%S") + "-" + secrets.token_hex(2)
        self.title = title
        self.messages = messages or []
        self.events = events or []
        self.created = created or time.time()
        self.updated = updated or self.created

    def to_json(self):
        return {"id": self.id, "title": self.title, "messages": self.messages, "events": self.events,
                "created": self.created, "updated": self.updated}


class Agent:
    """Runs one request at a time. `ui` supplies: show(kind, text, **extra) and approve(title, detail) -> bool."""

    def __init__(self, model, tools, ui, auto=False):
        self.model, self.tools, self.ui, self.auto = model, tools, ui, auto
        self.chat = Chat()
        self.stop = False

    def system_message(self):
        try:
            with open(self.tools.notes_path, encoding="utf-8") as f:
                notes = f.read().strip() or "(none yet)"
        except FileNotFoundError:
            notes = "(none yet)"
        if len(notes) > MAX_NOTES_CHARS:
            notes = notes[:MAX_NOTES_CHARS] + "\n...(NOTES.md continues: read_knowledge('NOTES.md', start_line=...))"
        kindex = "\n".join(f"- {f}: {d}" for f, d in self.tools.knowledge_files()) or "(none)"
        tool_text = "" if self.model.native_tools else TEXT_TOOL_HELP.format(tools=tools_as_text())
        return {"role": "system", "content": SYSTEM_PROMPT.format(
            user=os.environ.get("USER", "the user"), root=self.tools.root, os=sys.platform,
            tool_text=tool_text, notes=notes, kindex=kindex)}

    def trimmed(self):
        """Keep the conversation inside the model's context: shorten old tool results first."""
        msgs = [dict(m) for m in self.chat.messages]
        system = self.system_message()
        budget = max(8000, MAX_HISTORY_CHARS - len(system["content"]))
        total = sum(len(str(m.get("content") or "")) for m in msgs)
        i = 0
        while total > budget and i < len(msgs) - 6:
            m = msgs[i]
            c = str(m.get("content") or "")
            if m["role"] == "tool" or (m["role"] == "user" and c.startswith("[tool result")):
                if len(c) > 300:
                    m["content"] = c[:300] + "\n...(older result trimmed)"
                    total -= len(c) - len(m["content"])
            i += 1
        while total > budget and len(msgs) > 6:   # still too long: drop oldest turns
            total -= len(str(msgs.pop(0).get("content") or ""))
            while msgs and msgs[0]["role"] != "user":         # never start on a dangling tool result
                total -= len(str(msgs.pop(0).get("content") or ""))
        return [system] + msgs

    def describe(self, name, args):
        if name == "run_command":
            return "Run this command", args.get("command", "")
        if name == "write_file":
            c = args.get("content", "")
            verb = "Replace" if os.path.exists(self.tools._p(args.get("path", ""))) else "Create"
            return f"{verb} the file {args.get('path')}", c[:4000] + ("\n..." if len(c) > 4000 else "")
        if name == "edit_file":
            old = "\n".join("- " + l for l in str(args.get("old_text", "")).splitlines())
            new = "\n".join("+ " + l for l in str(args.get("new_text", "")).splitlines())
            return f"Edit the file {args.get('path')}", f"{old}\n{new}"
        return f"Use {name} outside the work folder", json.dumps(args)

    def run_tool(self, name, args):
        needs = name in NEEDS_APPROVAL or (name in ("read_file", "list_dir", "search_files", "find_files")
                                           and self.tools.outside(args.get("path", ".")))
        if needs and not self.auto:
            title, detail = self.describe(name, args)
            if not self.ui.approve(title, detail):
                return "The user declined this step. Ask what they want instead, or try another way."
        return self.tools.call(name, args)

    def _tool(self, name, args):
        self.ui.show("tool", f"{name} {json.dumps(args)[:300]}", name=name, args=_short_args(args))
        result = "Stopped by the user." if self.stop else self.run_tool(name, args)
        self.ui.show("result", result, name=name)
        return result

    def send(self, user_text):
        self.stop = False
        chat = self.chat
        if not chat.title:
            chat.title = re.sub(r"\s+", " ", user_text).strip()[:60]
        chat.messages.append({"role": "user", "content": user_text})
        for _ in range(MAX_STEPS):
            if self.stop:
                self.ui.show("info", "Stopped.")
                return
            try:
                msg = self.model.chat(self.trimmed(), tools_for_api())
            except Exception as e:
                self.ui.show("error", f"Couldn't get an answer from the model: {e}")
                return
            thoughts, text = split_thinking(msg.get("content") or "")
            if msg.get("reasoning_content") or msg.get("reasoning"):
                thoughts = ((msg.get("reasoning_content") or msg.get("reasoning")) + " " + thoughts).strip()
            if thoughts:
                self.ui.show("thinking", thoughts)
            calls = msg.get("tool_calls") or []

            if calls:   # native tool calling
                chat.messages.append({"role": "assistant", "content": text, "tool_calls": calls})
                if text:
                    self.ui.show("assistant", text)
                for c in calls:
                    fn = c.get("function", {})
                    raw = fn.get("arguments")
                    try:
                        args = json.loads(raw or "{}") if isinstance(raw, str) else (raw or {})
                    except json.JSONDecodeError:
                        args = {}
                    result = self._tool(fn.get("name", ""), args)
                    chat.messages.append({"role": "tool", "tool_call_id": c.get("id", fn.get("name", "")),
                                          "content": result})
                continue

            parsed = parse_text_tool_call(text)
            if parsed:   # text tool calling (models/servers without native tools)
                name, args, before = parsed
                chat.messages.append({"role": "assistant", "content": text})
                if before:
                    self.ui.show("assistant", before)
                result = self._tool(name, args)
                chat.messages.append({"role": "user", "content": f"[tool result for {name}]\n{result}"})
                continue

            chat.messages.append({"role": "assistant", "content": text})
            self.ui.show("assistant", text or "(no reply)")
            return
        self.ui.show("info", f"Paused after {MAX_STEPS} steps. Say 'continue' to keep going.")


def _short_args(args):
    out = {}
    for k, v in (args or {}).items():
        out[k] = v[:200] + "…" if isinstance(v, str) and len(v) > 200 else v
    return out


# --------------------------------------------------------------------------
# Terminal UI
# --------------------------------------------------------------------------

class CliUI:
    C = {"assistant": "", "thinking": "\033[2m", "tool": "\033[36m", "result": "\033[2m",
         "error": "\033[31m", "info": "\033[33m"}

    def show(self, kind, text, **extra):
        if kind == "result":
            lines = text.splitlines()
            text = "\n".join(lines[:12]) + (f"\n  ... ({len(lines) - 12} more lines)" if len(lines) > 12 else "")
        if kind == "thinking":
            text = "(thinking) " + text[:400]
        prefix = {"tool": "→ ", "result": "  "}.get(kind, "")
        print(f"{self.C.get(kind, '')}{prefix}{text}\033[0m\n")

    def approve(self, title, detail):
        print(f"\033[33m{title}?\033[0m\n{detail}\n")
        return input("Allow? [y/N] ").strip().lower() in ("y", "yes")


def run_cli(agent):
    print(f"GW Assistant {VERSION}  ·  model {agent.model.name}  ·  folder {agent.tools.root}")
    print("Type your request. Commands: /new (fresh chat), /quit\n")
    while True:
        try:
            text = input("\033[1myou>\033[0m ").strip()
        except (EOFError, KeyboardInterrupt):
            print()
            return
        if not text:
            continue
        if text in ("/quit", "/exit"):
            return
        if text == "/new":
            agent.chat = Chat()
            print("Started a new chat.\n")
            continue
        print()
        try:
            agent.send(text)
        except KeyboardInterrupt:
            print("\nStopped.\n")


# --------------------------------------------------------------------------
# Browser UI: local page on 127.0.0.1, and the staff-only Assistant tab on the GW hub website
# --------------------------------------------------------------------------

class WebUI:
    """Keeps chats (saved in ~/.gw-assistant/chats) and turns agent output into events for the page."""

    def __init__(self, agent_ref, chats_dir):
        self.agent = agent_ref
        self.dir = chats_dir
        os.makedirs(self.dir, exist_ok=True)
        self.lock = threading.RLock()
        self.pending = {}   # approval id -> [threading.Event, answer]
        self.busy = False

    # chats on disk
    def _path(self, cid):
        return os.path.join(self.dir, re.sub(r"[^\w-]", "", cid) + ".json")

    def save(self, chat):
        if not chat.messages:
            return
        chat.updated = time.time()
        tmp = self._path(chat.id) + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(chat.to_json(), f)
        os.replace(tmp, self._path(chat.id))

    def load(self, cid):
        with open(self._path(cid), encoding="utf-8") as f:
            d = json.load(f)
        for e in d.get("events", []):
            if e.get("kind") == "approve" and e.get("answered") is None:
                e["answered"] = False   # app restarted while it was waiting
        return Chat(d["id"], d.get("title", ""), d.get("messages"), d.get("events"), d.get("created"), d.get("updated"))

    def list(self):
        out = []
        for f in os.listdir(self.dir):
            if f.endswith(".json"):
                try:
                    with open(os.path.join(self.dir, f), encoding="utf-8") as fh:
                        d = json.load(fh)
                    out.append({"id": d["id"], "title": d.get("title", ""), "updated": d.get("updated", 0)})
                except (OSError, ValueError, KeyError):
                    continue
        cur = self.agent.chat
        if not any(c["id"] == cur.id for c in out):
            out.append({"id": cur.id, "title": cur.title, "updated": time.time()})
        return sorted(out, key=lambda c: -c["updated"])[:100]

    def delete(self, cid):
        try:
            os.remove(self._path(cid))
        except FileNotFoundError:
            pass

    # agent output
    def push(self, ev):
        with self.lock:
            chat = self.agent.chat
            ev["id"] = len(chat.events)
            chat.events.append(ev)

    def show(self, kind, text, **extra):
        self.push(dict(kind=kind, text=text, **extra))

    def approve(self, title, detail):
        if self.agent.auto:
            return True
        ev = threading.Event()
        aid = "a" + secrets.token_hex(4)
        with self.lock:
            self.pending[aid] = [ev, False]
            event = {"kind": "approve", "text": title, "detail": detail, "approval": aid, "answered": None}
            self.push(event)
        ev.wait()
        ok = self.pending.pop(aid)[1]
        event["answered"] = ok
        return ok

    def answer(self, aid, ok, always=False):
        p = self.pending.get(aid)
        if p:
            if ok and always:
                self.agent.auto = True
            p[1] = bool(ok)
            p[0].set()


def local_page(token, hub_url, port):
    pair = f"{hub_url}#assistant-pair={token}@{port}" if hub_url else ""
    hub_link = (f'<a class="gwa-btn ghost small" href="{pair}" target="_blank" rel="noopener" '
                f'title="Opens the Assistant tab on the Golden\'s Wasteland hub and connects it to this computer">'
                f'Open on the GW hub ↗</a>') if pair else ""
    return f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>GW Assistant</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Saira+Condensed:wght@600;800&family=Saira:wght@400;500;600&display=swap">
<style>
:root{{color-scheme:light dark;--bg:light-dark(#f3e3c4,#1b140f);--panel:light-dark(#fbf1de,#261c15);--panel2:light-dark(#ecd5ad,#30241a);
--ink:light-dark(#2a1c10,#f1e2c8);--mute:light-dark(#6f5639,#b89c7a);--line:light-dark(#d6b888,#4a3826);--sienna:light-dark(#9c4f1c,#e08a4a);
--red:light-dark(#c42a1f,#ff5a45);--ok:light-dark(#3f6b2a,#8fc76a);--warn:light-dark(#8a5a00,#f0b453)}}
*{{box-sizing:border-box}}body{{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 Saira,system-ui,sans-serif}}
.top{{background:var(--ink);color:var(--bg);padding:10px max(3vw,14px);display:flex;gap:14px;align-items:center;flex-wrap:wrap}}
.top b{{font:800 24px "Saira Condensed",Saira,sans-serif;letter-spacing:.01em}}.top span{{opacity:.75;font-size:14px}}
.top .gwa-btn.ghost{{margin-left:auto;color:var(--bg);text-decoration:none;display:inline-flex;align-items:center;border-color:color-mix(in srgb,var(--bg) 40%,transparent)}}
main{{padding:16px max(3vw,14px)}}main .gwa{{height:calc(100vh - 100px)}}
{UI_CSS}
</style></head><body>
<div class="top"><b>GW Assistant</b><span>Runs on this computer with your local model. Nothing is sent anywhere.</span>{hub_link}</div>
<main id="root"></main>
<script>{UI_JS}</script>
<script>GWAssistant.mount(document.getElementById("root"), {{ base: "", token: {json.dumps(token)} }});</script>
</body></html>"""


def get_token(home):
    path = os.path.join(home, "token")
    try:
        with open(path, encoding="utf-8") as f:
            t = f.read().strip()
            if len(t) >= 20:
                return t
    except FileNotFoundError:
        pass
    t = secrets.token_urlsafe(24)
    os.makedirs(home, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(t)
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
    return t


def run_web(agent, ui, port, token, allowed_origins, hub_url, server_name, open_browser=True):
    page = local_page(token, hub_url, port).encode()
    hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
    self_origins = {f"http://{h}" for h in hosts}

    def worker(text):
        try:
            agent.send(text)
        except Exception as e:
            ui.show("error", f"{type(e).__name__}: {e}")
        finally:
            with ui.lock:
                ui.save(agent.chat)
                ui.busy = False

    cache = {"t": 0, "models": []}

    def status():
        if time.time() - cache["t"] > 30:
            cache["models"] = list_models(agent.model.base) or cache["models"]
            cache["t"] = time.time()
        models = cache["models"]
        return {"version": VERSION, "server": server_name, "model": agent.model.name, "models": models,
                "folder": agent.tools.root, "auto": agent.auto, "busy": ui.busy,
                "chat": {"id": agent.chat.id, "title": agent.chat.title}, "chats": ui.list()}

    class H(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *a):
            pass

        def _origin_ok(self):
            origin = self.headers.get("Origin")
            return origin is None or origin in self_origins or origin in allowed_origins

        def _cors(self):
            origin = self.headers.get("Origin")
            if origin and origin in allowed_origins:
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")

        def _send(self, code, body, ctype="application/json"):
            self.send_response(code)
            self._cors()
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _json(self, obj, code=200):
            self._send(code, json.dumps(obj).encode())

        def _guard(self):
            # Only this computer's pages and the GW hub may talk to the assistant, and only with the pairing key.
            if self.headers.get("Host") not in hosts:
                self._json({"error": "bad host"}, 403)
                return False
            if not self._origin_ok():
                self._json({"error": "This website isn't allowed to use the assistant."}, 403)
                return False
            if not secrets.compare_digest(self.headers.get("X-GW-Token", ""), token):
                self._json({"error": "not paired"}, 401)
                return False
            return True

        def do_OPTIONS(self):
            origin = self.headers.get("Origin")
            if origin not in allowed_origins:
                return self._send(403, b"")
            self.send_response(204)
            self._cors()
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, X-GW-Token")
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.send_header("Access-Control-Max-Age", "600")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_GET(self):
            path = self.path.split("?")[0]
            if path in ("/", "/index.html"):
                if self.headers.get("Host") not in hosts:
                    return self._send(403, b"bad host", "text/plain")
                return self._send(200, page, "text/html; charset=utf-8")
            if path == "/favicon.ico":
                return self._send(204, b"", "image/x-icon")
            if path == "/api/ping":   # lets the hub tell "not running" apart from "not paired"
                return self._json({"ok": True, "app": "gw-assistant", "version": VERSION})
            if not self._guard():
                return
            if path == "/api/poll":
                q = dict(re.findall(r"(\w+)=([^&]*)", self.path.split("?", 1)[1] if "?" in self.path else ""))
                since = int(q.get("since") or 0)
                with ui.lock:
                    chat = agent.chat
                    reset = q.get("chat", "") != chat.id
                    evs = chat.events[0 if reset else since:]
                    return self._json({"status": status(), "events": evs, "reset": reset})
            self._json({"error": "not found"}, 404)

        def do_POST(self):
            if not self._guard():
                return
            if self.headers.get("Content-Type", "").split(";")[0] != "application/json":
                return self._json({"error": "send JSON"}, 415)
            n = int(self.headers.get("Content-Length") or 0)
            try:
                body = json.loads(self.rfile.read(n) or b"{}")
            except ValueError:
                return self._json({"error": "bad JSON"}, 400)
            path = self.path.split("?")[0]
            with ui.lock:
                if path == "/api/send":
                    text = str(body.get("text", "")).strip()
                    if ui.busy:
                        return self._json({"error": "Still working on the last request."}, 409)
                    if not text:
                        return self._json({"error": "Empty message."}, 400)
                    ui.busy = True
                    ui.show("user", text)
                    threading.Thread(target=worker, args=(text,), daemon=True).start()
                    return self._json({"ok": True})
                if path == "/api/approve":
                    ui.answer(body.get("id"), body.get("ok"), body.get("always"))
                    return self._json({"ok": True})
                if path == "/api/stop":
                    agent.stop = True
                    for aid in list(ui.pending):
                        ui.answer(aid, False)
                    return self._json({"ok": True})
                if path in ("/api/chats/new", "/api/chats/open", "/api/chats/delete"):
                    if ui.busy:
                        return self._json({"error": "Wait for the current request to finish (or press Stop)."}, 409)
                    if path.endswith("/new"):
                        ui.save(agent.chat)
                        agent.chat = Chat()
                    elif path.endswith("/open"):
                        ui.save(agent.chat)
                        try:
                            agent.chat = ui.load(str(body.get("id", "")))
                        except (OSError, ValueError, KeyError):
                            return self._json({"error": "That chat couldn't be opened."}, 404)
                    else:
                        cid = str(body.get("id", ""))
                        ui.delete(cid)
                        if cid == agent.chat.id:
                            agent.chat = Chat()
                    return self._json({"ok": True})
                if path == "/api/settings":
                    if "model" in body and body["model"]:
                        agent.model.name = str(body["model"])
                        agent.model.native_tools = True
                    if "folder" in body and body["folder"]:
                        f = os.path.abspath(os.path.expanduser(str(body["folder"])))
                        if not os.path.isdir(f):
                            return self._json({"error": f"Folder not found: {f}"}, 400)
                        agent.tools.root = f
                    if "auto" in body:
                        agent.auto = bool(body["auto"])
                    return self._json({"ok": True})
            self._json({"error": "not found"}, 404)

    srv = ThreadingHTTPServer(("127.0.0.1", port), H)
    srv.daemon_threads = True
    url = f"http://127.0.0.1:{port}"
    print(f"GW Assistant {VERSION} is running at {url}")
    print(f"  model {agent.model.name}  ·  folder {agent.tools.root}")
    if hub_url:
        print(f"  To use it from the GW hub's staff Assistant tab, click 'Open on the GW hub' on that page.")
    print("Leave this window open. Press Ctrl+C here to quit.")
    if open_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nBye.")


# --------------------------------------------------------------------------

DEFAULT_HUB = "https://greg071707.github.io/goldens-wasteland-hub/"


def main():
    ap = argparse.ArgumentParser(description="GW Assistant: a local Claude-style helper for Nemotron.")
    ap.add_argument("--folder", default=os.getcwd(), help="work folder (default: current folder)")
    ap.add_argument("--url", help="model server URL, e.g. http://127.0.0.1:11434/v1 (default: auto-detect)")
    ap.add_argument("--model", help="model name (default: first model with 'nemotron' in its name)")
    ap.add_argument("--cli", action="store_true", help="chat in the terminal instead of the browser")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--no-browser", action="store_true", help="don't open the browser automatically")
    ap.add_argument("--auto", action="store_true", help="don't ask before writing files or running commands")
    ap.add_argument("--context", type=int, default=16384,
                    help="context size in tokens (Ollama only; default 16384, 0 = Ollama's own setting)")
    ap.add_argument("--text-tools", action="store_true",
                    help="use text tool calls (try this if the model ignores tools)")
    ap.add_argument("--hub", default=DEFAULT_HUB,
                    help="GW hub page allowed to connect (use --hub '' to turn the website link off)")
    a = ap.parse_args()

    home = os.path.join(os.path.expanduser("~"), ".gw-assistant")
    folder = os.path.abspath(os.path.expanduser(a.folder))
    if not os.path.isdir(folder):
        raise SystemExit(f"Folder not found: {folder}")
    base, name, server = find_server(a.url, a.model)
    global MAX_HISTORY_CHARS
    if server == "Ollama" and a.context:
        MAX_HISTORY_CHARS = int(a.context * 2.8)
    elif server == "Ollama":
        MAX_HISTORY_CHARS = 9000
    model = Model(base, name, ollama=(server == "Ollama"), context=a.context if server == "Ollama" else 0)
    if a.text_tools:
        model.native_tools = False
    tools = Tools(folder, os.path.join(home, "NOTES.md"))
    print(f"Connected to {server} at {base}, model: {name}")
    if a.cli:
        return run_cli(Agent(model, tools, CliUI(), auto=a.auto))
    agent = Agent(model, tools, None, auto=a.auto)
    ui = WebUI(agent, os.path.join(home, "chats"))
    agent.ui = ui
    m = re.match(r"^(https?://[^/]+)", a.hub or "")
    allowed = {m.group(1)} if m else set()
    run_web(agent, ui, a.port, get_token(home), allowed, a.hub, server, not a.no_browser)


UI_JS = r"""/* GW Assistant chat UI. Shared by the local app page and the staff-only tab on the GW hub.
   window.GWAssistant.mount(rootEl, { base, token, onUnpaired, pairHelp }) */
(() => {
  "use strict";

  const TOOL_LABEL = {
    list_dir: (a) => `Looked in ${a.path && a.path !== "." ? a.path : "the work folder"}`,
    read_file: (a) => `Read ${a.path}`,
    search_files: (a) => `Searched for “${a.pattern}”${a.path && a.path !== "." ? " in " + a.path : ""}`,
    find_files: (a) => `Found files named ${a.glob}`,
    write_file: (a) => `Wrote ${a.path}`,
    edit_file: (a) => `Edited ${a.path}`,
    run_command: (a) => `Ran ${short(a.command, 70)}`,
    remember: () => "Saved a note",
    search_knowledge: (a) => `Looked up “${a.query}” in the GW notes`,
    read_knowledge: (a) => `Read the GW notes: ${a.name}`,
  };
  const STARTERS = [
    "What's in this folder? Give me a quick tour.",
    "Find where the chat commands are registered and list them.",
    "Check the XML files here for mistakes.",
    "What plugins are built but not installed yet?",
    "Explain this error and fix it: ",
  ];

  function short(s, n) { s = String(s || ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; }
  function el(tag, props, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k === "text") e.textContent = v;
      else if (k === "html") e.innerHTML = v;
      else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? "" : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) e.append(k);
    return e;
  }
  function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

  // Small, safe markdown: everything is escaped first, then a few patterns are turned back on.
  function md(src) {
    const blocks = [];
    let s = String(src || "").replace(/```([\w+-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
      blocks.push({ lang, code: code.replace(/\n$/, "") });
      return `\u0000${blocks.length - 1}\u0000`;
    });
    s = esc(s);
    const inline = (t) => t
      .replace(/`([^`\n]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[\s(])\*([^*\n]+)\*/g, "$1<em>$2</em>")
      .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    const out = [];
    let list = null;
    const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
    for (const line of s.split("\n")) {
      let m;
      if ((m = line.match(/^\u0000(\d+)\u0000$/))) { closeList(); out.push(line); continue; }
      if ((m = line.match(/^(#{1,4})\s+(.*)$/))) { closeList(); out.push(`<h4>${inline(m[2])}</h4>`); continue; }
      if ((m = line.match(/^\s*[-*•]\s+(.*)$/))) { if (list !== "ul") { closeList(); out.push("<ul>"); list = "ul"; } out.push(`<li>${inline(m[1])}</li>`); continue; }
      if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) { if (list !== "ol") { closeList(); out.push("<ol>"); list = "ol"; } out.push(`<li>${inline(m[1])}</li>`); continue; }
      closeList();
      out.push(line.trim() ? `<p>${inline(line)}</p>` : "");
    }
    closeList();
    let html = out.join("");
    html = html.replace(/\u0000(\d+)\u0000/g, (_, i) => {
      const b = blocks[+i];
      return `<div class="gwa-code"><div class="gwa-code-bar"><span>${esc(b.lang || "code")}</span><button type="button" class="gwa-copy">Copy</button></div><pre><code>${esc(b.code)}</code></pre></div>`;
    });
    return html;
  }

  function mount(root, opts) {
    const o = Object.assign({ base: "", token: "" }, opts || {});
    let since = 0, chatId = null, status = null, timer = null, lastTool = null, offline = false, failures = 0;

    async function api(path, body) {
      const init = { method: body ? "POST" : "GET", headers: { "X-GW-Token": o.token } };
      if (body) { init.headers["Content-Type"] = "application/json"; init.body = JSON.stringify(body); }
      const res = await fetch(o.base + path, init);
      if (res.status === 401) { const e = new Error("unpaired"); e.unpaired = true; throw e; }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
      return data;
    }

    // ---------- layout ----------
    const chatList = el("ul", { class: "gwa-chats" });
    const modelSel = el("select", { class: "gwa-input", "aria-label": "Model", onchange: () => save({ model: modelSel.value }) });
    const folderIn = el("input", { class: "gwa-input", "aria-label": "Work folder", spellcheck: "false" });
    const folderBtn = el("button", { type: "button", class: "gwa-btn ghost small", text: "Change", onclick: () => save({ folder: folderIn.value }) });
    const autoBox = el("input", { type: "checkbox", onchange: () => save({ auto: autoBox.checked }) });
    const dot = el("span", { class: "gwa-dot" });
    const connText = el("span", { text: "Connecting…" });
    const side = el("aside", { class: "gwa-side" },
      el("button", { type: "button", class: "gwa-btn wide", text: "+ New chat", onclick: () => act("/api/chats/new").then(() => resetView()) }),
      el("h5", { text: "Chats" }), chatList,
      el("details", { class: "gwa-settings" },
        el("summary", { text: "Settings" }),
        el("label", { text: "Model" }), modelSel,
        el("label", { text: "Work folder" }), el("div", { class: "gwa-row" }, folderIn, folderBtn),
        el("label", { class: "gwa-check" }, autoBox, " Don't ask before edits and commands"),
      ),
      el("p", { class: "gwa-conn" }, dot, connText),
    );
    const log = el("div", { class: "gwa-log", "aria-live": "polite" });
    const box = el("textarea", { class: "gwa-box", rows: "2", placeholder: "Ask anything… Enter sends, Shift+Enter makes a new line." });
    const sendBtn = el("button", { type: "button", class: "gwa-btn", text: "Send", onclick: send });
    const stopBtn = el("button", { type: "button", class: "gwa-btn ghost", text: "Stop", hidden: true, onclick: () => act("/api/stop") });
    const working = el("div", { class: "gwa-working", hidden: true }, el("span", { class: "gwa-spin" }), el("span", { text: "Working…" }));
    const title = el("h3", { class: "gwa-title", text: "New chat" });
    const main = el("section", { class: "gwa-main" },
      el("div", { class: "gwa-head" }, title, el("span", { class: "gwa-sub" })),
      log, working,
      el("div", { class: "gwa-compose" }, box, el("div", { class: "gwa-actions" }, stopBtn, sendBtn)),
    );
    const offlinePanel = el("div", { class: "gwa-offline", hidden: true });
    const app = el("div", { class: "gwa" }, side, main);
    root.replaceChildren(app, offlinePanel);

    box.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
    box.addEventListener("input", () => { box.style.height = "auto"; box.style.height = Math.min(box.scrollHeight, 260) + "px"; });
    log.addEventListener("click", (e) => {
      const b = e.target.closest(".gwa-copy");
      if (b) { navigator.clipboard?.writeText(b.closest(".gwa-code").querySelector("code").textContent); b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1500); }
    });

    function act(path, body) { return api(path, body || {}).then((r) => { poll(true); return r; }).catch(showErr); }
    function showErr(e) { if (e.unpaired) return goOffline(true); add(el("div", { class: "gwa-msg gwa-error", text: e.message })); }
    async function save(s) {
      try { await api("/api/settings", s); poll(true); }
      catch (e) { showErr(e); }
    }
    async function send() {
      const text = box.value.trim();
      if (!text || status?.busy) return;
      box.value = ""; box.style.height = "";
      try { await api("/api/send", { text }); poll(true); } catch (e) { box.value = text; showErr(e); }
    }

    function add(node) {
      const near = log.scrollHeight - log.scrollTop - log.clientHeight < 120;
      log.append(node);
      if (near) log.scrollTop = log.scrollHeight;
      return node;
    }
    function resetView() { since = 0; log.replaceChildren(); lastTool = null; }
    function starters() {
      return el("div", { class: "gwa-empty" },
        el("h3", { text: "What are we working on?" }),
        el("p", { class: "gwa-sub", text: "It can read and search your files, edit them and run commands. It asks before changing anything." }),
        el("div", { class: "gwa-chips" }, STARTERS.map((t) => el("button", { type: "button", class: "gwa-chip", text: t, onclick: () => { box.value = t; box.focus(); } }))),
      );
    }

    function renderEvent(e) {
      log.querySelector(".gwa-empty")?.remove();
      if (e.kind === "user") return add(el("div", { class: "gwa-msg gwa-user", text: e.text }));
      if (e.kind === "assistant") return add(el("div", { class: "gwa-msg gwa-bot", html: md(e.text) }));
      if (e.kind === "thinking") return add(el("details", { class: "gwa-think" }, el("summary", { text: "Thinking" }), el("p", { text: e.text })));
      if (e.kind === "tool") {
        const label = (TOOL_LABEL[e.name] || ((a) => e.name))(e.args || {});
        const body = el("pre", { class: "gwa-result", text: "…" });
        lastTool = add(el("details", { class: "gwa-tool" }, el("summary", {}, el("span", { class: "gwa-ico", text: "›" }), label), body));
        return lastTool;
      }
      if (e.kind === "result") {
        if (lastTool) {
          lastTool.querySelector(".gwa-result").textContent = e.text;
          if (/^ERROR|declined/.test(e.text)) lastTool.classList.add("bad");
        } else add(el("pre", { class: "gwa-result", text: e.text }));
        return;
      }
      if (e.kind === "approve") return add(approvalCard(e));
      add(el("div", { class: `gwa-msg gwa-${e.kind === "error" ? "error" : "info"}`, text: e.text }));
    }

    function approvalCard(e) {
      const detail = el("pre", { class: "gwa-diff" });
      for (const line of String(e.detail || "").split("\n")) {
        detail.append(el("span", { class: line.startsWith("+ ") ? "add" : line.startsWith("- ") ? "del" : "", text: line + "\n" }));
      }
      const buttons = el("div", { class: "gwa-row" });
      const card = el("div", { class: "gwa-approve" }, el("strong", { text: e.text + "?" }), detail, buttons);
      const mark = (ok, always) => {
        buttons.replaceChildren(el("em", { text: ok ? (always ? "Allowed, and it won't ask again until you turn asking back on in Settings" : "Allowed") : "Declined" }));
        card.classList.add(ok ? "ok" : "no");
      };
      const decide = (ok, always) => { api("/api/approve", { id: e.approval, ok, always }).catch(showErr); mark(ok, always); };
      if (e.answered != null) mark(e.answered); // already answered (history)
      else buttons.append(
        el("button", { type: "button", class: "gwa-btn", text: "Allow", onclick: () => decide(true) }),
        el("button", { type: "button", class: "gwa-btn ghost", text: "Decline", onclick: () => decide(false) }),
        el("button", { type: "button", class: "gwa-btn ghost small", text: "Allow all", title: "Stop asking until you turn it back on in Settings", onclick: () => decide(true, true) }),
      );
      return card;
    }

    function renderStatus(s) {
      status = s;
      dot.className = "gwa-dot on";
      connText.textContent = `${s.server} · ${short(s.model, 28)}`;
      if (document.activeElement !== modelSel) {
        modelSel.replaceChildren(...(s.models.length ? s.models : [s.model]).map((m) => el("option", { value: m, text: m, selected: m === s.model })));
      }
      if (document.activeElement !== folderIn) folderIn.value = s.folder;
      autoBox.checked = s.auto;
      main.querySelector(".gwa-sub").textContent = s.folder;
      working.hidden = !s.busy; stopBtn.hidden = !s.busy; sendBtn.disabled = s.busy;
      chatList.replaceChildren(...s.chats.map((c) => el("li", { class: c.id === s.chat.id ? "on" : "" },
        el("button", { type: "button", class: "gwa-chatbtn", text: c.title || "New chat", title: c.title, onclick: () => act("/api/chats/open", { id: c.id }) }),
        el("button", { type: "button", class: "gwa-del", text: "×", "aria-label": "Delete chat", onclick: () => { if (confirm("Delete this chat?")) act("/api/chats/delete", { id: c.id }); } }),
      )));
      title.textContent = s.chat.title || "New chat";
    }

    function goOffline(unpaired) {
      offline = true;
      app.hidden = true;
      offlinePanel.hidden = false;
      dot.className = "gwa-dot";
      if (unpaired && o.onUnpaired) o.onUnpaired();
      offlinePanel.replaceChildren(o.pairHelp ? o.pairHelp(unpaired) : el("p", { text: unpaired ? "This page isn't paired with the assistant." : "The assistant stopped. Start it again in Terminal." }));
    }

    async function poll(now) {
      clearTimeout(timer);
      try {
        const r = await api(`/api/poll?since=${chatId ? since : 0}&chat=${encodeURIComponent(chatId || "")}`);
        failures = 0;
        if (offline) { offline = false; app.hidden = false; offlinePanel.hidden = true; }
        if (r.status.chat.id !== chatId) { chatId = r.status.chat.id; resetView(); if (r.reset) { /* server sent full history */ } }
        renderStatus(r.status);
        for (const e of r.events) { renderEvent(e); since = e.id + 1; }
        if (!log.children.length) log.append(starters());
      } catch (e) {
        if (e.unpaired) return goOffline(true);
        if (++failures >= 2) goOffline(false);
      }
      timer = setTimeout(poll, status?.busy ? 500 : offline ? 4000 : 1500);
    }
    poll(true);
    return { stop: () => clearTimeout(timer), refresh: () => poll(true) };
  }

  window.GWAssistant = { mount, md };
})();
"""

UI_CSS = r"""/* GW Assistant chat UI. Uses the GW hub colour variables; the local page defines the same ones. */
.gwa{display:grid;grid-template-columns:250px 1fr;gap:0;height:min(78vh,900px);min-height:520px;background:var(--panel);border:1px solid var(--line);border-radius:12px;overflow:hidden;color:var(--ink);font:15px/1.55 Saira,system-ui,sans-serif}
.gwa[hidden]{display:none}
.gwa-side{background:var(--panel2);border-right:1px solid var(--line);padding:14px;display:flex;flex-direction:column;gap:8px;overflow-y:auto}
.gwa-side h5{margin:10px 0 0;font:600 13px Saira,sans-serif;text-transform:uppercase;letter-spacing:.06em;color:var(--mute)}
.gwa-chats{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px;flex:1;overflow-y:auto;min-height:60px}
.gwa-chats li{display:flex;align-items:center;border-radius:8px}
.gwa-chats li.on,.gwa-chats li:hover{background:var(--panel)}
.gwa-chatbtn{flex:1;text-align:left;background:none;border:0;color:var(--ink);font:inherit;font-size:14px;padding:7px 9px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.gwa-del{background:none;border:0;color:var(--mute);font-size:18px;cursor:pointer;padding:0 8px;visibility:hidden}
.gwa-chats li:hover .gwa-del,.gwa-chats li.on .gwa-del{visibility:visible}
.gwa-settings{border-top:1px solid var(--line);padding-top:8px;font-size:14px}
.gwa-settings summary{cursor:pointer;font-weight:600;padding:4px 0}
.gwa-settings label{display:block;margin:8px 0 3px;color:var(--mute);font-size:13px}
.gwa-settings .gwa-check{display:flex;gap:6px;align-items:flex-start;color:var(--ink)}
.gwa-input{width:100%;background:var(--bg);color:var(--ink);border:1px solid var(--line);border-radius:7px;padding:6px 8px;font:inherit;font-size:13px}
.gwa-row{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.gwa-row .gwa-input{flex:1}
.gwa-conn{margin:0;font-size:12px;color:var(--mute);display:flex;gap:6px;align-items:center}
.gwa-dot{width:8px;height:8px;border-radius:50%;background:var(--red);flex:none}
.gwa-dot.on{background:var(--ok)}
.gwa-main{display:flex;flex-direction:column;min-height:0}
.gwa-head{padding:12px 18px;border-bottom:1px solid var(--line);display:flex;gap:12px;align-items:baseline;flex-wrap:wrap}
.gwa-title{margin:0;font:600 20px "Saira Condensed",Saira,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:60%}
.gwa-sub{color:var(--mute);font-size:13px;overflow-wrap:anywhere}
.gwa-log{flex:1;overflow-y:auto;padding:18px clamp(12px,3vw,32px);display:flex;flex-direction:column;gap:12px}
.gwa-msg{max-width:780px;overflow-wrap:anywhere}
.gwa-msg p{margin:0 0 .5em}.gwa-msg p:last-child{margin:0}
.gwa-msg h4{margin:.6em 0 .3em;font:600 18px "Saira Condensed",Saira,sans-serif}
.gwa-msg ul,.gwa-msg ol{margin:.2em 0 .6em;padding-left:1.4em}
.gwa-msg code{background:var(--bg);border:1px solid var(--line);border-radius:4px;padding:0 4px;font:13px ui-monospace,Menlo,monospace}
.gwa-user{align-self:flex-end;background:var(--ink);color:var(--bg);border-radius:14px 14px 4px 14px;padding:9px 14px;white-space:pre-wrap}
.gwa-bot{align-self:flex-start}
.gwa-error{color:var(--red);font-weight:500}
.gwa-info{color:var(--warn);font-size:14px}
.gwa-code{border:1px solid var(--line);border-radius:8px;overflow:hidden;margin:.4em 0}
.gwa-code-bar{display:flex;justify-content:space-between;align-items:center;background:var(--panel2);padding:3px 10px;font-size:12px;color:var(--mute)}
.gwa-copy{background:none;border:0;color:var(--sienna);cursor:pointer;font:inherit;font-weight:600}
.gwa-code pre{margin:0;padding:10px 12px;overflow-x:auto;background:var(--bg)}
.gwa-code code{border:0;padding:0;background:none}
.gwa-tool,.gwa-think{font-size:14px;color:var(--mute);max-width:780px}
.gwa-tool summary,.gwa-think summary{cursor:pointer;list-style:none;display:flex;gap:6px;align-items:center}
.gwa-tool summary::-webkit-details-marker,.gwa-think summary::-webkit-details-marker{display:none}
.gwa-ico{display:inline-block;transition:transform .15s;font-weight:700;color:var(--sienna)}
.gwa-tool[open] .gwa-ico{transform:rotate(90deg)}
.gwa-tool.bad summary{color:var(--red)}
.gwa-think summary::before{content:"◌ ";color:var(--sienna)}
.gwa-think p{white-space:pre-wrap;font-style:italic;margin:6px 0 0 16px}
.gwa-result{margin:6px 0 0 16px;max-height:260px;overflow:auto;background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:8px 10px;font:12px/1.45 ui-monospace,Menlo,monospace;white-space:pre-wrap;color:var(--ink)}
.gwa-approve{border:2px solid var(--warn);border-radius:10px;padding:12px 14px;max-width:780px;background:var(--panel2);display:flex;flex-direction:column;gap:8px}
.gwa-approve.ok{border-color:var(--ok)}.gwa-approve.no{border-color:var(--line);opacity:.8}
.gwa-diff{margin:0;max-height:300px;overflow:auto;background:var(--bg);border-radius:6px;padding:8px 10px;font:12px/1.45 ui-monospace,Menlo,monospace;white-space:pre-wrap}
.gwa-diff .add{color:var(--ok)}.gwa-diff .del{color:var(--red)}
.gwa-working{display:flex;gap:8px;align-items:center;padding:0 clamp(12px,3vw,32px) 6px;color:var(--mute);font-size:14px}
.gwa-working[hidden]{display:none}
.gwa-spin{width:14px;height:14px;border:2px solid var(--line);border-top-color:var(--sienna);border-radius:50%;animation:gwa-spin .8s linear infinite}
@keyframes gwa-spin{to{transform:rotate(360deg)}}
.gwa-compose{border-top:1px solid var(--line);padding:12px clamp(12px,3vw,24px);display:flex;gap:10px;align-items:flex-end}
.gwa-box{flex:1;resize:none;background:var(--bg);color:var(--ink);border:1px solid var(--line);border-radius:10px;padding:10px 12px;font:inherit;min-height:46px;max-height:260px}
.gwa-box:focus,.gwa-input:focus{outline:2px solid var(--sienna);outline-offset:-1px}
.gwa-actions{display:flex;gap:6px}
.gwa-btn{background:var(--red);color:#fff;border:0;border-radius:8px;padding:9px 16px;font:600 15px Saira,sans-serif;cursor:pointer;min-height:40px}
.gwa-btn.ghost{background:transparent;color:var(--ink);border:1px solid var(--line)}
.gwa-btn.small{padding:5px 10px;min-height:32px;font-size:13px}
.gwa-btn.wide{width:100%}
.gwa-btn:disabled{opacity:.45;cursor:default}
.gwa-empty{margin:auto;text-align:center;max-width:560px;padding:20px}
.gwa-empty h3{font:800 28px "Saira Condensed",Saira,sans-serif;margin:0 0 6px}
.gwa-chips{display:flex;flex-wrap:wrap;gap:8px;justify-content:center;margin-top:14px}
.gwa-chip{background:var(--panel2);border:1px solid var(--line);color:var(--ink);border-radius:999px;padding:7px 14px;font:inherit;font-size:14px;cursor:pointer}
.gwa-chip:hover{border-color:var(--sienna)}
.gwa-offline{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:clamp(18px,3vw,32px);max-width:760px}
.gwa-offline[hidden]{display:none}
.gwa-offline ol{padding-left:1.3em}.gwa-offline li{margin:.35em 0}
.gwa-offline code{background:var(--bg);border:1px solid var(--line);border-radius:4px;padding:1px 5px;font:13px ui-monospace,Menlo,monospace;user-select:all}
@media(max-width:760px){.gwa{grid-template-columns:1fr;height:auto}.gwa-side{border-right:0;border-bottom:1px solid var(--line);max-height:none}.gwa-chats{max-height:140px}.gwa-log{min-height:50vh;max-height:65vh}}
.assistant-desk{max-width:none}
"""


if __name__ == "__main__":
    main()
