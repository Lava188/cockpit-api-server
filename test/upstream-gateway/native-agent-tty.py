"""Drive the existing interactive launcher through a Windows pseudo console."""

import re
import sys
import threading
import time

from winpty import PtyProcess


def main():
    child = PtyProcess.spawn(sys.argv[1:], dimensions=(32, 120))
    markers = {word: threading.Event() for word in ("gpt-6.2-sol", "F01_FIRST_OK", "F01_FOLLOWUP_OK")}
    errors = set()

    def drain():
        tail = ""
        while True:
            try:
                chunk = child.read(4096)
            except (EOFError, OSError):
                return
            # The inline TUI queries the terminal cursor. A pseudo console has
            # no terminal emulator to send the device status reply.
            if "\x1b[6n" in chunk:
                try:
                    child.write("\x1b[1;1R")
                except (EOFError, OSError):
                    return
            tail = (tail + chunk)[-16384:]
            for word, found in markers.items():
                if word in tail:
                    found.set()
            errors.update(re.findall(
                r"native_agent_protocol_rejected|native_agent_session_limit|unsupported history item structure|"
                r"(?:tools|input)\[\d{1,5}\](?:\.tools\[\d{1,5}\])?(?:\.(?:name|type|parameters|strict))?",
                tail,
            ))

    def wait_for(word):
        if not markers[word].wait(15):
            raise RuntimeError("Interactive Codex missing marker " + word + " " + ", ".join(sorted(errors)))

    def submit(text, exiting=False):
        child.write(text)
        time.sleep(0.6)
        child.write("\r")
        time.sleep(0.6)
        try:
            child.write(" ")
            child.write("\x7f")
        except (EOFError, OSError):
            if not exiting:
                raise

    threading.Thread(target=drain, daemon=True).start()
    try:
        wait_for("gpt-6.2-sol")
        time.sleep(3)
        submit("Run the existing calculator test in this workspace.")
        wait_for("F01_FIRST_OK")
        print("F01_FIRST_OK", flush=True)
        time.sleep(0.5)
        submit("Explain the test result from the previous turn.")
        wait_for("F01_FOLLOWUP_OK")
        print("F01_FOLLOWUP_OK", flush=True)
        submit("/exit", exiting=True)
        for _ in range(40):
            if not child.isalive():
                return child.exitstatus
            time.sleep(0.1)
        raise RuntimeError("Interactive Codex did not exit")
    finally:
        if child.isalive():
            child.terminate(force=True)


if __name__ == "__main__":
    sys.exit(main())
