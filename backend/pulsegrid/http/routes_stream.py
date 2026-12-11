"""字节流：间隔树、入箱、预览、入册。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from pulsegrid.http.deps import get_principal
from pulsegrid.pipeline.hexbody import HexSyntax
from pulsegrid.policy import route_declaration
from pulsegrid.security.hmac_session import Principal

router = APIRouter()


@router.get("/route")
def route_policy(principal: Principal = Depends(get_principal)) -> dict:
    """pulsegrid-01 选定的远动账实路线：乙路径，锁定且不得混用。"""
    del principal
    return route_declaration()


class PreviewBody(BaseModel):
    hex_body: str = Field(min_length=2, max_length=20000)
    note: str = Field(default="", max_length=200)


class IngestBody(BaseModel):
    batch_no: str = Field(min_length=1, max_length=40)
    hex_body: str = Field(min_length=2, max_length=20000)
    note: str = Field(default="", max_length=200)


@router.get("/yard")
def yard(request: Request, principal: Principal = Depends(get_principal)) -> dict:
    del principal
    return request.app.state.yard.to_tree()


@router.get("/inbox")
def inbox(request: Request, principal: Principal = Depends(get_principal)) -> dict:
    del principal
    return {"rows": request.app.state.store.list_inbox()}


@router.post("/preview")
def preview(body: PreviewBody, request: Request, principal: Principal = Depends(get_principal)) -> dict:
    try:
        return request.app.state.pipeline.preview(body.hex_body, body.note, principal.badge)
    except HexSyntax as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc


@router.post("/ingest")
def ingest(body: IngestBody, request: Request, principal: Principal = Depends(get_principal)) -> dict:
    try:
        return request.app.state.pipeline.ingest(
            badge=principal.badge,
            batch_no=body.batch_no.strip(),
            hex_body=body.hex_body,
            note=body.note,
        )
    except HexSyntax as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc
