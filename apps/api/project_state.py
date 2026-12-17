"""Project state shared by the mutation routes."""

from fastapi import HTTPException

from . import store


def editable(db, pid):
    p = store.read(db, "projects", pid)
    if store.active(db, p):
        raise HTTPException(409, "请先取消或完成当前重建")
    return p
