#!/usr/bin/env python3
"""توليد أيقونات الإضافة (PNG) بألوان Canva دون أي اعتماديات خارجية.

يرسم تدرّجاً بنفسجياً→سماوياً مع دائرة بيضاء وسهم، ويكتب PNG صالحاً
باستخدام zlib من المكتبة القياسية فقط.
"""
import struct
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "icons"


def chunk(kind: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(kind + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", crc)


def write_png(path: Path, size: int) -> None:
    rows = []
    for y in range(size):
        row = bytearray(b"\x00")  # filter type 0
        for x in range(size):
            t = x / max(size - 1, 1)
            r = int(0x7D + (0x00 - 0x7D) * t)
            g = int(0x2A + (0xC4 - 0x2A) * t)
            b = int(0xE8 + (0xCC - 0xE8) * t)
            # دائرة بيضاء في المنتصف (تمثّل زر الإدراج)
            cx, cy = x - size / 2, y - size / 2
            if cx * cx + cy * cy <= (size * 0.26) ** 2:
                r, g, b = 255, 255, 255
            # سهم أفقي داخل الدائرة: عمود + رأس مثلث (اختبار داخل مثلث)
            shaft = abs(cy) <= size * 0.05 and -size * 0.17 <= cx <= size * 0.04
            tip_x, base_x = size * 0.19, size * 0.04
            half_h = size * 0.13
            in_head = base_x <= cx <= tip_x and abs(cy) <= half_h * (tip_x - cx) / max(tip_x - base_x, 1)
            if shaft or in_head:
                r, g, b = 0x7D, 0x2A, 0xE8
            row += bytes((r, g, b))
        rows.append(bytes(row))
    raw = b"".join(rows)
    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )
    path.write_bytes(png)
    print(f"✓ {path} ({size}x{size})")


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for size, name in [(16, "icon16.png"), (48, "icon48.png"), (128, "icon128.png")]:
        write_png(OUT / name, size)


if __name__ == "__main__":
    main()
