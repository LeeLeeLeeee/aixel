"""Runs the draw.py an AI wrote in its run folder. Only look scripts call this, inside the sandbox of resources/stages/look.sh."""
import runpy
import signal
import sys
import traceback
from pathlib import Path


def run(seconds=60):
    if not Path('draw.py').exists():
        return
    signal.alarm(seconds)
    try:
        runpy.run_path('draw.py', run_name='__main__')
    except SystemExit as stop:
        if stop.code:
            sys.exit(f'draw.py: {stop.code}')
    except BaseException:
        traceback.print_exc(limit=-3)
        sys.exit(1)
    signal.alarm(0)
