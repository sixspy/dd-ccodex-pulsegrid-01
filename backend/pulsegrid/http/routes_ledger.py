"""遥测册、隔离廊、链路窗与 pulsegrid-01 三面板同源核对。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request

from pulsegrid.http.deps import get_principal
from pulsegrid.pipeline.consistency import build_consistency, enrich_link_rows
from pulsegrid.security.hmac_session import Principal

router = APIRouter()


@router.get("/telemetry")
def telemetry(
    request: Request,
    bay: str = "",
    limit: int = Query(default=200, ge=1, le=500),
    principal: Principal = Depends(get_principal),
) -> dict:
    del principal
    return {"rows": request.app.state.store.list_telemetry(limit=limit, bay=bay.strip())}


@router.get("/quarantine")
def quarantine(
    request: Request,
    limit: int = Query(default=200, ge=1, le=500),
    principal: Principal = Depends(get_principal),
) -> dict:
    del principal
    return {"rows": request.app.state.store.list_quarantine(limit=limit)}


@router.get("/link-board")
def link_board(request: Request, principal: Principal = Depends(get_principal)) -> dict:
    del principal
    # 行内追加 apci_len_faults/kit_complete/phase_bar，与 /consistency 同源派生，
    # 前端链路相位条直接渲染，避免相位条把越界草稿标成齐套。
    return {"rows": enrich_link_rows(request.app.state.store)}


@router.get("/consistency")
def consistency(request: Request, principal: Principal = Depends(get_principal)) -> dict:
    del principal
    return build_consistency(request.app.state.store, request.app.state.yard)
