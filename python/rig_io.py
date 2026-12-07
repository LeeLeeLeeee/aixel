"""File boundaries shared by the standalone rig tools."""
import argparse
import json
import os
import sys
import tempfile
from pathlib import Path


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def replace_bytes(path, content):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as file:
        temporary = Path(file.name)
        try:
            file.write(content)
            file.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def write_json(path, value):
    replace_bytes(path, (json.dumps(value, ensure_ascii=False, indent=1, allow_nan=False) + "\n").encode("utf-8"))


def part_name(name):
    if not isinstance(name, str) or not name or name in (".", "..") or any(
        c in name for c in "/\\:*?[]<>|\"\x00"
    ):
        raise ValueError(f"파일에 쓸 수 없는 이름입니다: {name!r}")
    return name


def run_tool(description, operations):
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument("operation", choices=operations)
    parser.add_argument("request", type=Path, help="JSON 파일. 상대 입력 경로는 이 파일의 위치 기준")
    parser.add_argument("output", type=Path, help="새 결과 폴더")
    args = parser.parse_args()
    try:
        request = args.request.resolve()
        output = args.output.resolve()
        if output.exists():
            raise ValueError(f"새 결과 폴더가 필요합니다: {output}")
        with tempfile.TemporaryDirectory(dir=output.parent) as scratch:
            work = Path(scratch) / "output"
            work.mkdir()
            result = operations[args.operation](read_json(request), request.parent, work)
            write_json(work / "result.json", result)
            os.rename(work, output)
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(f"{args.operation}: {error}", file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False, allow_nan=False))
    return 0
