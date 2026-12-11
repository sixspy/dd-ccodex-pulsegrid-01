"""十六进制切帧。按 0x68 与长度字节行走。

pulsegrid-01（乙路径）切帧纪律：

* 长度字节与实收字节吻合的 APDU 正常切出；
* 报头声明长度超出实际剩余（或长度越界）时，把该畸形 APCI 帧**按实际收到的
  字节**切成一条 ``broken`` 切片作为隔离证据（``declared`` 记报头谎称值，
  ``actual`` 记该段长度字节之后实际到手的字节数），绝不按谎称长度越界读取；
* 若畸形段之后还能找到一个自身长度自洽、控制域可解析的 0x68 帧边界，则在该
  边界重同步，继续切出同批其余合规帧——乙路径不搞整批连坐；
* 找不到重同步点时，畸形段一直保留到缓冲末尾（现场单帧 PG-APCI-01 即此形）。
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from pulsegrid.link.apci import parse_apci

_HEX = set("0123456789abcdefABCDEF")
_CA = re.compile(r"(?:公共地址|CA)\s*(\d{1,5})", re.IGNORECASE)


class HexSyntax(Exception):
    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


@dataclass
class FrameSlice:
    raw: bytes
    garbage: bool = False
    broken: bool = False
    declared: int | None = None
    actual: int | None = None


def parse_hex(text: str) -> bytes:
    cleaned: list[str] = []
    for char in text.strip():
        if char in " \t\r\n,:":
            continue
        if char not in _HEX:
            raise HexSyntax("含有非十六进制字符")
        cleaned.append(char)
    if not cleaned:
        raise HexSyntax("十六进制为空")
    if len(cleaned) % 2:
        raise HexSyntax("十六进制长度为奇数")
    if len(cleaned) > 16384:
        raise HexSyntax("十六进制过长")
    return bytes.fromhex("".join(cleaned))


def _valid_boundary(buf: bytes, pos: int) -> bool:
    """pos 处是否像一个长度自洽且 APCI 可解析的帧起点（重同步候选）。"""
    size = len(buf)
    if pos + 2 > size or buf[pos] != 0x68:
        return False
    declared = buf[pos + 1]
    if declared < 4 or declared > 253 or pos + 2 + declared > size:
        return False
    candidate = buf[pos : pos + 2 + declared]
    return parse_apci(candidate).error == ""


def _find_resync(buf: bytes, start: int) -> int | None:
    """从 start 起找最早的合法帧边界；找不到返回 None。"""
    size = len(buf)
    pos = start
    while pos < size:
        if buf[pos] == 0x68 and _valid_boundary(buf, pos):
            return pos
        pos += 1
    return None


def split_apdu(buf: bytes) -> list[FrameSlice]:
    slices: list[FrameSlice] = []
    index = 0
    size = len(buf)
    while index < size:
        if buf[index] != 0x68:
            end = index + 1
            while end < size and buf[end] != 0x68:
                end += 1
            slices.append(FrameSlice(raw=buf[index:end], garbage=True))
            index = end
            continue
        if index + 1 >= size:
            slices.append(FrameSlice(raw=buf[index:], broken=True))
            break
        declared = buf[index + 1]
        need = 2 + declared
        length_lies = declared < 4 or declared > 253 or index + need > size
        if not length_lies:
            slices.append(FrameSlice(raw=buf[index : index + need], declared=declared, actual=declared))
            index += need
            continue
        # 报头虚报长度：畸形段按实收字节剥离，并尝试在后续合法帧边界重同步。
        resync = _find_resync(buf, index + 2)
        if resync is not None and resync > index:
            bad_raw = buf[index:resync]
            slices.append(
                FrameSlice(
                    raw=bad_raw,
                    broken=True,
                    declared=declared,
                    actual=max(0, len(bad_raw) - 2),
                )
            )
            index = resync
            continue
        slices.append(
            FrameSlice(
                raw=buf[index:],
                broken=True,
                declared=declared,
                actual=max(0, size - index - 2),
            )
        )
        break
    return slices


def best_effort_ca(raw: bytes) -> int | None:
    """从不信任谎报长度的畸形帧里尽力恢复公共地址。

    典型 I 帧布局：0x68(1) + 长度(1) + 控制域(4) + ASDU 头(类型/VSQ/COT/Origin
    共 4) + 公共地址(2 小端)，即 CA 位于 raw[10:12]。长度字节虽假，其后实际
    到手的控制域与 ASDU 头仍在缓冲里，故可取证归属到厂站。
    """
    if len(raw) >= 12 and raw[0] == 0x68:
        ca = raw[10] | (raw[11] << 8)
        if 1 <= ca <= 65535:
            return ca
    return None


def ca_hint(note: str) -> int | None:
    match = _CA.search(note or "")
    if not match:
        return None
    value = int(match.group(1))
    if value > 65535:
        return None
    return value
