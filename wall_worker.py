"""Run the existing Windows room wall pipeline for queued photo sets."""

import argparse
from contextlib import contextmanager
import logging
import msvcrt
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time

from photo_builds import read_json, write_json


logger = logging.getLogger(__name__)
TERMINAL = {"ready", "candidate", "failed"}


@contextmanager
def worker_lock(path: Path):
    with path.open("a+b") as lock:
        lock.seek(0)
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError as error:
            raise SystemExit("Обработчик Room3D уже запущен для этого каталога.") from error
        try:
            yield
        finally:
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)


def pipeline_command(args, photos: Path, measurements: Path):
    runtime = args.data / "wall-pipeline"
    runtime.mkdir(parents=True, exist_ok=True)
    if not (args.pipeline / "rebuild_walls.py").is_file():
        raise ValueError(f"Не найден rebuild_walls.py в {args.pipeline}.")
    for script in args.pipeline.glob("*.py"):
        target = runtime / script.name
        if not target.is_file() or target.read_bytes() != script.read_bytes():
            shutil.copyfile(script, target)
    return [
        sys.executable, "-u", str(runtime / "rebuild_walls.py"), str(photos), str(measurements),
        "--meshroom", str(args.meshroom), "--blender", str(args.blender), "--vision-python", str(args.vision_python),
    ]


def process_build(args, request: Path, env: dict):
    folder = request.parent
    status_file = folder / "status.json"
    if read_json(status_file).get("state") in TERMINAL:
        return
    write_json(status_file, {"state": "running"})
    logger.info("Running wall build %s", folder.name)
    try:
        job = read_json(request)
        if not re.fullmatch(r"[a-f0-9]{32}", job.get("photo_id", "")):
            raise ValueError("Некорректный идентификатор фотокомплекта.")
        photos = args.data / f"{job['photo_id']}.zip"
        measurements = folder / "measurements.json"
        write_json(measurements, {key: job[key] for key in ("ab_m", "ac_m")})
        command = pipeline_command(args, photos, measurements)
        log = folder / "pipeline.log"
        with log.open("ab") as output:
            output.write(b"\n--- Room3D pipeline ---\n")
            output.flush()
            offset = output.tell()
            result = subprocess.run(command, stdout=output, stderr=subprocess.STDOUT, env=env)
        with log.open(encoding="utf-8", errors="replace") as output:
            output.seek(offset)
            lines = output.read().splitlines()
        if result.returncode:
            message = next((line for line in reversed(lines) if line.startswith("Wall pipeline: ")), "")
            raise ValueError(message or f"Пайплайн завершился с кодом {result.returncode}. См. журнал.")

        exported = next((line.removeprefix("Exported: ") for line in reversed(lines) if line.startswith("Exported: ")), "")
        model = Path(exported).resolve()
        output_dir = args.data / "wall-pipeline" / "output"
        if not model.is_relative_to(output_dir) or model.name not in {"room_aligned.glb", "room_aligned_candidate.glb"}:
            raise ValueError("Пайплайн не сообщил путь к итоговому GLB.")
        report = read_json(model.with_name("architecture_report.json"))
        passed = report.get("passed_photo_check")
        if report.get("output") != model.name or type(passed) is not bool:
            raise ValueError("Нет отчёта проверки для итогового GLB.")
        partial = folder / "model.part"
        try:
            shutil.copyfile(model, partial)
            partial.replace(folder / "model.glb")
        finally:
            partial.unlink(missing_ok=True)
        write_json(status_file, {"state": "ready" if passed else "candidate"})
        logger.info("Finished wall build %s (photo check: %s)", folder.name, passed)
    except (OSError, ValueError, KeyError) as error:
        logger.exception("Wall build %s failed", folder.name)
        write_json(status_file, {"state": "failed", "error": str(error)[:900]})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", required=True, type=Path)
    parser.add_argument("--pipeline", required=True, type=Path)
    parser.add_argument("--meshroom", required=True, type=Path)
    parser.add_argument("--blender", required=True, type=Path)
    parser.add_argument("--vision-python", required=True, type=Path)
    parser.add_argument("--check", nargs=2, type=Path, metavar=("PHOTOS", "MEASUREMENTS"))
    args = parser.parse_args()
    args.data = args.data.resolve()
    args.data.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ, OPENBLAS_NUM_THREADS="1", PYTHONUTF8="1", OPENCV_IO_ENABLE_OPENEXR="1")
    with worker_lock(args.data / "wall-worker.lock"):
        if args.check:
            raise SystemExit(subprocess.call([*pipeline_command(args, *args.check), "--check"], env=env))
        logging.basicConfig(filename=args.data / "wall-worker.log", encoding="utf-8", level=logging.INFO,
                            format="%(asctime)s %(levelname)s %(message)s")
        jobs = args.data / "builds"
        jobs.mkdir(exist_ok=True)
        logger.info("Watching %s", jobs)
        while True:
            try:
                for request in sorted(jobs.glob("*/request.json"), key=lambda path: path.stat().st_mtime):
                    process_build(args, request, env)
            except (OSError, ValueError):
                logger.exception("Could not read the wall build queue")
            time.sleep(3)


if __name__ == "__main__":
    main()
