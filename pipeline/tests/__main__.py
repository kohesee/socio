"""Run every test file in this directory: `python -m pipeline.tests` (npm test).

Each file is a plain script with its own runner, so they run as subprocesses
rather than through a test framework; the exit code is non-zero if any fails.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

here = Path(__file__).resolve().parent
env = {**os.environ, "PYTHONWARNINGS": "ignore", "PYTHONIOENCODING": "utf-8"}
failed = []
for path in sorted(here.glob("test_*.py")):
    print(f"== {path.stem}", flush=True)
    result = subprocess.run([sys.executable, str(path)], env=env)
    if result.returncode != 0:
        failed.append(path.stem)
    print(flush=True)

print("All test files passed." if not failed else f"Failed: {', '.join(failed)}")
raise SystemExit(1 if failed else 0)
