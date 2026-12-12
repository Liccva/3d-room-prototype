from io import BytesIO
from lzma import LZMAError
from pathlib import Path
from zipfile import BadZipFile, ZipFile
from zlib import error as ZlibError

from PIL import Image


MAX_PHOTO_BYTES = 20_000_000
MAX_PHOTOS_BYTES = 2_000_000_000
MAX_ARCHIVE_BYTES = MAX_PHOTOS_BYTES + 4 * 1024**2


def check_photo_archive(path: Path) -> int:
    try:
        with ZipFile(path) as archive:
            files = archive.infolist()
            if not 30 <= len(files) <= 300:
                raise ValueError(f"В ZIP должно быть от 30 до 300 фотографий. Найдено: {len(files)}.")

            names = set()
            total = 0
            for entry in files:
                name = entry.filename
                if entry.is_dir() or "/" in name or "\\" in name:
                    raise ValueError(f"Файл «{name}» должен лежать в корне ZIP.")
                if Path(name).suffix.lower() not in {".jpg", ".jpeg"}:
                    raise ValueError(f"Файл «{name}» должен иметь расширение .jpg или .jpeg.")
                if name.casefold() in names:
                    raise ValueError(f"В ZIP повторяется имя файла «{name}».")
                names.add(name.casefold())
                if entry.flag_bits & 1:
                    raise ValueError(f"Файл «{name}» защищён паролем.")
                if entry.file_size > MAX_PHOTO_BYTES:
                    raise ValueError(f"Фото «{name}» больше 20 МБ.")
                total += entry.file_size
                if total > MAX_PHOTOS_BYTES:
                    raise ValueError("Фотографии после распаковки занимают больше 2 ГБ.")

            for entry in files:
                name = entry.filename
                try:
                    with archive.open(entry) as stream:
                        content = stream.read(MAX_PHOTO_BYTES + 1)
                    if len(content) != entry.file_size:
                        raise ValueError(f"Размер файла «{name}» в ZIP указан неверно.")
                    with Image.open(BytesIO(content), formats=["JPEG"]) as image:
                        width, height = image.size
                        if max(width, height) < 3000 or min(width, height) < 2000:
                            raise ValueError(
                                f"Фото «{name}» имеет разрешение {width} × {height}. Требуется не менее 3000 × 2000."
                            )
                        image.load()
                except (
                    BadZipFile, LZMAError, ZlibError, NotImplementedError, OSError,
                    RuntimeError, SyntaxError, Image.DecompressionBombError,
                ) as error:
                    raise ValueError(f"Не удалось прочитать «{name}» как JPEG.") from error
    except BadZipFile as error:
        raise ValueError("Не удалось открыть ZIP. Выберите исправный архив.") from error
    return len(files)
