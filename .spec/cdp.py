import base64
import json
import os
import subprocess
import tempfile
import time
import urllib.request

import websocket

CHROME = r"C:\Program Files\Google\Chrome\Application\chrome.exe"


class Browser:
    def __init__(self, port=9333, width=1280, height=720, extra_flags=None):
        self.port = port
        self.user_data = tempfile.mkdtemp(prefix="chrome_test_")
        flags = [
            CHROME,
            "--headless=new",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-dev-shm-usage",
            "--mute-audio",
            "--hide-scrollbars",
            "--enable-webgl",
            "--ignore-gpu-blocklist",
            "--enable-unsafe-swiftshader",
            f"--window-size={width},{height}",
            f"--remote-debugging-port={port}",
            f"--user-data-dir={self.user_data}",
            "about:blank",
        ]
        if extra_flags:
            flags[1:1] = extra_flags
        self.proc = subprocess.Popen(flags, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.msg_id = 0
        self.logs = []
        self.exceptions = []
        self.ws = None
        self._connect()

    def _connect(self):
        deadline = time.time() + 25
        targets = None
        while time.time() < deadline:
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{self.port}/json", timeout=2) as r:
                    targets = json.loads(r.read().decode("utf-8"))
                page_targets = [t for t in targets if t.get("type") == "page"]
                if page_targets:
                    ws_url = page_targets[0]["webSocketDebuggerUrl"]
                    self.ws = websocket.create_connection(ws_url, timeout=60)
                    break
            except Exception:
                pass
            time.sleep(0.3)
        if self.ws is None:
            raise RuntimeError("Could not connect to Chrome DevTools")
        for dom in ("Page", "Runtime", "Log"):
            self.send(f"{dom}.enable", {})
        self.send("Emulation.setDeviceMetricsOverride", {
            "width": 1280, "height": 720, "deviceScaleFactor": 1, "mobile": False
        })

    def send(self, method, params=None, timeout=60):
        self.msg_id += 1
        mid = self.msg_id
        self.ws.settimeout(timeout)
        self.ws.send(json.dumps({"id": mid, "method": method, "params": params or {}}))
        while True:
            raw = self.ws.recv()
            msg = json.loads(raw)
            if msg.get("id") == mid:
                if "error" in msg:
                    raise RuntimeError(f"CDP error {method}: {msg['error']}")
                return msg.get("result", {})
            self._handle_event(msg)

    def _handle_event(self, msg):
        m = msg.get("method")
        p = msg.get("params", {})
        if m == "Runtime.consoleAPICalled":
            args = []
            for a in p.get("args", []):
                if "value" in a:
                    args.append(str(a["value"]))
                elif "description" in a:
                    args.append(str(a["description"]))
            self.logs.append({"type": p.get("type"), "text": " ".join(args), "t": time.time()})
        elif m == "Runtime.exceptionThrown":
            d = p.get("exceptionDetails", {})
            ex = d.get("exception", {})
            text = ex.get("description") or d.get("text") or json.dumps(d)
            self.exceptions.append(text)
            self.logs.append({"type": "exception", "text": text, "t": time.time()})
        elif m == "Log.entryAdded":
            e = p.get("entry", {})
            self.logs.append({"type": "log_" + e.get("level", "info"), "text": e.get("text", ""), "t": time.time()})

    def pump(self, seconds=0.2):
        end = time.time() + seconds
        self.ws.settimeout(0.2)
        while time.time() < end:
            try:
                raw = self.ws.recv()
                self._handle_event(json.loads(raw))
            except Exception:
                pass

    def navigate(self, url, wait=2.0):
        self.send("Page.navigate", {"url": url})
        self.pump(wait)

    def eval(self, expr, timeout=30):
        r = self.send("Runtime.evaluate", {
            "expression": expr,
            "returnByValue": True,
            "awaitPromise": True,
        }, timeout=timeout)
        if "exceptionDetails" in r:
            ex = r["exceptionDetails"].get("exception", {})
            raise RuntimeError("JS exception: " + str(ex.get("description") or r["exceptionDetails"]))
        return r.get("result", {}).get("value")

    def screenshot(self, path):
        r = self.send("Page.captureScreenshot", {"format": "png", "captureBeyondViewport": False})
        data = base64.b64decode(r["data"])
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        with open(path, "wb") as f:
            f.write(data)
        return path

    def key_down(self, key, code=None, vk=None):
        p = {"type": "keyDown", "key": key, "code": code or key}
        if vk is not None:
            p["windowsVirtualKeyCode"] = vk
        self.send("Input.dispatchKeyEvent", p)

    def key_up(self, key, code=None, vk=None):
        p = {"type": "keyUp", "key": key, "code": code or key}
        if vk is not None:
            p["windowsVirtualKeyCode"] = vk
        self.send("Input.dispatchKeyEvent", p)

    def tap_key(self, key, code=None, vk=None):
        self.key_down(key, code, vk)
        self.pump(0.05)
        self.key_up(key, code, vk)
        self.pump(0.05)

    def mouse_move(self, x, y):
        self.send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y, "buttons": 0})

    def mouse_down(self, x, y, button="left"):
        b = {"left": 0, "middle": 1, "right": 2}.get(button, 0)
        self.send("Input.dispatchMouseEvent", {
            "type": "mousePressed", "x": x, "y": y, "button": button, "buttons": b + 1, "clickCount": 1
        })

    def mouse_up(self, x, y, button="left"):
        self.send("Input.dispatchMouseEvent", {
            "type": "mouseReleased", "x": x, "y": y, "button": button, "buttons": 0, "clickCount": 1
        })

    def click(self, x, y, button="left"):
        self.mouse_down(x, y, button)
        self.pump(0.06)
        self.mouse_up(x, y, button)
        self.pump(0.06)

    def wheel(self, x, y, delta_y):
        self.send("Input.dispatchMouseEvent", {
            "type": "mouseWheel", "x": x, "y": y, "deltaX": 0, "deltaY": delta_y
        })
        self.pump(0.05)

    def close(self):
        try:
            self.ws.close()
        except Exception:
            pass
        try:
            self.proc.terminate()
            self.proc.wait(timeout=5)
        except Exception:
            try:
                self.proc.kill()
            except Exception:
                pass
