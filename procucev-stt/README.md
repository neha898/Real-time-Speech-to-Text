# Real-time Speech to Text (Hindi · English · Hinglish)

Web app that transcribes live microphone speech and stores every transcription in a relational database with a full CRUD dashboard.

**Stack:** Python · FastAPI · WebSockets · SQLAlchemy · PostgreSQL (SQLite fallback) · faster-whisper (open-source Whisper, self-hosted) · vanilla JS + AudioWorklet

## How it works
1. Browser captures the mic, downsamples to 16 kHz PCM (AudioWorklet) and streams it over a WebSocket.
2. Server keeps a rolling utterance buffer, sends **partial** transcripts every ~1.5 s while you talk and a **final** one after a pause (energy-based VAD + Whisper VAD).
3. On Stop, the full transcript is saved via `POST /api/transcriptions`.
4. The dashboard lists / searches / edits / deletes / creates entries.

Language modes: *Auto-detect*, *Hinglish (Roman script)*, *Hindi (Devanagari)*, *English*. A fallback **Browser speech API** engine is also included.

## REST API
`GET /api/transcriptions?q=` · `POST /api/transcriptions` · `GET|PUT|DELETE /api/transcriptions/{id}` · `WS /ws/transcribe`

## Run locally
```bash
python -m venv venv && source venv/bin/activate
pip install -r requirements.txt
uvicorn backend.main:app --reload      # http://localhost:8000
```
Set `DATABASE_URL` (see `.env.example`) for PostgreSQL; otherwise SQLite is used. The microphone needs HTTPS or localhost.

## Docker
```bash
docker build -t stt . && docker run -p 7860:7860 -e DATABASE_URL=... stt
```
