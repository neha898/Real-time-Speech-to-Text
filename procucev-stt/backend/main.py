import asyncio, json, logging, os
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from typing import Optional

import numpy as np
from fastapi import Depends, FastAPI, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from . import stt
from .database import Base, engine, get_db
from .models import Transcription

log = logging.getLogger("stt")
Base.metadata.create_all(engine)
app = FastAPI(title="Real-time Speech to Text")
POOL = ThreadPoolExecutor(max_workers=1)  # one inference at a time

# ---------- schemas ----------
class In(BaseModel):
    title: str = Field("", max_length=200)
    text: str = Field(..., min_length=1)
    language: str = "auto"
    engine: str = "whisper"
    duration_sec: float = 0

class Patch(BaseModel):
    title: Optional[str] = Field(None, max_length=200)
    text: Optional[str] = Field(None, min_length=1)

class Out(In):
    model_config = ConfigDict(from_attributes=True)
    id: int
    created_at: datetime
    updated_at: datetime

def get_or_404(db: Session, id: int) -> Transcription:
    row = db.get(Transcription, id)
    if not row:
        raise HTTPException(404, "Transcription not found")
    return row

# ---------- CRUD ----------
@app.get("/api/health")
def health():
    return {"ok": True}

@app.get("/api/transcriptions")
def list_(q: str = "", skip: int = 0, limit: int = Query(100, le=500), db: Session = Depends(get_db)):
    stmt = select(Transcription)
    if q:
        like = f"%{q}%"
        stmt = stmt.where(or_(Transcription.text.ilike(like), Transcription.title.ilike(like)))
    total = db.scalar(select(func.count()).select_from(stmt.subquery()))
    rows = db.scalars(stmt.order_by(Transcription.id.desc()).offset(skip).limit(limit)).all()
    return {"total": total, "items": [Out.model_validate(r) for r in rows]}

@app.post("/api/transcriptions", response_model=Out, status_code=201)
def create(body: In, db: Session = Depends(get_db)):
    row = Transcription(**body.model_dump())
    db.add(row); db.commit(); db.refresh(row)
    return row

@app.get("/api/transcriptions/{id}", response_model=Out)
def read(id: int, db: Session = Depends(get_db)):
    return get_or_404(db, id)

@app.put("/api/transcriptions/{id}", response_model=Out)
def update(id: int, body: Patch, db: Session = Depends(get_db)):
    row = get_or_404(db, id)
    for k, v in body.model_dump(exclude_none=True).items():
        setattr(row, k, v)
    db.commit(); db.refresh(row)
    return row

@app.delete("/api/transcriptions/{id}", status_code=204)
def delete(id: int, db: Session = Depends(get_db)):
    db.delete(get_or_404(db, id)); db.commit()

# ---------- real-time streaming ----------
SR = 16000
SIL_RMS = float(os.getenv("SILENCE_RMS", "0.012"))  # below this = silence
SIL_END, MIN_UTT, MAX_UTT, PARTIAL_EVERY = 0.8, 0.6, 18.0, 1.5  # seconds

class Stream:
    """Rolling utterance buffer: emits partials while speaking, a final after a pause."""
    def __init__(self, mode):
        self.mode = mode
        self.reset()

    def reset(self):
        self.buf, self.silence, self.voiced, self.last_partial = np.zeros(0, np.float32), 0.0, False, 0

    def add(self, raw: bytes):
        a = np.frombuffer(raw[: len(raw) // 2 * 2], dtype=np.int16).astype(np.float32) / 32768
        if not len(a):
            return
        self.buf = np.concatenate([self.buf, a])
        if float(np.sqrt(np.mean(a * a))) >= SIL_RMS:
            self.voiced, self.silence = True, 0.0
        else:
            self.silence += len(a) / SR

    async def _run(self):
        return await asyncio.get_running_loop().run_in_executor(POOL, stt.transcribe, self.buf.copy(), self.mode)

    async def step(self):
        n = len(self.buf)
        if not self.voiced:
            if n > SR:
                self.buf = self.buf[-SR // 2:]  # keep only a short lead-in
            return []
        if (self.silence >= SIL_END and n / SR >= MIN_UTT) or n / SR >= MAX_UTT:
            text = await self._run(); self.reset()
            return [{"type": "final", "text": text}]
        if n - self.last_partial >= PARTIAL_EVERY * SR:
            self.last_partial = n
            return [{"type": "partial", "text": await self._run()}]
        return []

    async def flush(self):
        if self.voiced and len(self.buf) > 0.3 * SR:
            return await self._run()
        return ""

@app.websocket("/ws/transcribe")
async def ws_transcribe(ws: WebSocket):
    await ws.accept()
    s = None
    try:
        while True:
            msg = await ws.receive()
            if msg["type"] == "websocket.disconnect":
                break
            if msg.get("text") is not None:
                data = json.loads(msg["text"])
                if data.get("type") == "start":
                    s = Stream(data.get("language", "auto"))
                    await asyncio.get_running_loop().run_in_executor(POOL, stt.get_model)  # warm up
                    await ws.send_json({"type": "ready"})
                elif data.get("type") == "stop":
                    text = await s.flush() if s else ""
                    await ws.send_json({"type": "final", "text": text})
                    await ws.send_json({"type": "done"})
                    break
            elif msg.get("bytes") and s:
                s.add(msg["bytes"])
                for ev in await s.step():
                    await ws.send_json(ev)
    except WebSocketDisconnect:
        pass
    except Exception as e:  # noqa
        log.exception("stream failed")
        try:
            await ws.send_json({"type": "error", "message": str(e)})
        except Exception:
            pass
    try:
        await ws.close()
    except Exception:
        pass

app.mount("/", StaticFiles(directory=Path(__file__).parent.parent / "frontend", html=True), name="ui")
