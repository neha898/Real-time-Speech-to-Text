FROM python:3.11-slim
ENV PYTHONUNBUFFERED=1 HF_HOME=/models
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
ARG WHISPER_MODEL=base
ENV WHISPER_MODEL=${WHISPER_MODEL}
# bake the open-source model into the image so the first request is fast
RUN python -c "from faster_whisper import WhisperModel; WhisperModel('${WHISPER_MODEL}', device='cpu', compute_type='int8')"
COPY . .
RUN useradd -m -u 1000 user && chown -R user /app /models
USER user
EXPOSE 7860
CMD uvicorn backend.main:app --host 0.0.0.0 --port ${PORT:-7860}
