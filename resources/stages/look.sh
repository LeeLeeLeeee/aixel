#!/bin/sh
# look.sh <python> <run folder> <look script> [codex]: runs the draw.py an AI wrote and shows it what that drew (W166).
# <look script> is one of ours, python/<name>.py: it calls draw_code.run(), then makes its own views.
# The AI's code may not reach the network, start other programs or write outside its run folder. Codex already runs its
# whole shell inside such a sandbox, and a second one cannot be started in it.
set -e
here=$(cd "$(dirname "$0")/../.." && pwd -P)
folder=$(cd "$2" && pwd -P)
# The program itself: a version manager's `python3` is a script that starts another program.
python=$("$1" -I -c 'import sys; print(sys.executable)')
cd "$folder"
if [ "$4" = codex ]; then exec "$python" -I -B "$here/python/$3.py"; fi
exec sandbox-exec -D "FOLDER=$folder" -p '(version 1)(allow default)(deny network*)(deny mach-lookup)(deny process-fork)(deny file-write*)(allow file-write* (subpath (param "FOLDER")) (literal "/dev/null"))' \
  "$python" -I -B "$here/python/$3.py"
