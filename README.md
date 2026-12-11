# PulseGrid（47）— 变电站远动调度台

**所属领域**：系统与存储
**子方向**：畸形字节流 · 电力远动
**帧机理**：IEC 60870-5-104 APCI/ASDU

调度台是一整屏：顶上当班条，左侧间隔树，中间字节入流和即时译码，底下遥测册、隔离廊、链路窗。

## 一键起

```bash
docker compose up -d --build
```

浏览器 http://127.0.0.1:15111  工牌 `grid01` / 口令 `grid01`

## 本地

```bash
pip install -r requirements.txt
set PULSEGRID_DB=data/pulsegrid.sqlite
set PYTHONPATH=backend
uvicorn pulsegrid.app:app --host 0.0.0.0 --port 15111
pytest -q
python scripts/count_loc.py
```

## pulsegrid-01 · APCI长度谎称禁入遥测册（乙路径）

现场报文 `PG-APCI-01`（`fixtures/pg_apci_01.json`）：长度字节声明 42（0x2A），
其后实际只有 14 字节。调度台**锁定乙路径**：畸形 APCI 帧按实收字节精准剥离进
隔离廊留证计数（`APCI_LEN`，含原始 hex/声明-实长/CA11 归属），同批长度吻合的
合规帧照常入遥测册，双册分账；长度校验面、遥测册、链路相位条由
`/api/ledger/consistency` 同一证据源派生，有虚报证据时相位条标
`APCI_LEN虚报·已隔离` 且全局不得假绿。甲路径（整批连坐）已否决，代码不混用。

运行时交付验收（真实拉起 uvicorn，含复现/混合批/双工牌争用/1000 帧压测与
中位时延预算，39 项检查，报告写 `evidence/pulsegrid-01/`）：

```bash
PYTHONPATH=backend .venv/bin/pytest -q                      # 15 passed
.venv/bin/python scripts/verify_pulsegrid_01.py --spawn      # 39/39 PASS
node scripts/ui_smoke_pulsegrid_01.cjs                      # 可选：真实 Chromium 五页冒烟+截图
```

五页交付物：登录条（登录卡/顶栏工牌条）、间隔树、帧入册台（含「复现 PG-APCI-01」）、
隔离廊、遥测册；另含同源一致性条与链路相位条。详见 `DELIVERY-pulsegrid-01.md`。
