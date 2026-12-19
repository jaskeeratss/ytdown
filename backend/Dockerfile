FROM python:3.12-slim

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY . ./backend

ENV MEDIAX_HOST=0.0.0.0
ENV MEDIAX_PORT=7860

EXPOSE 7860

# Honors $PORT injected by Render/Railway/Koyeb, or falls back to 7860 (Hugging Face Spaces)
CMD ["sh", "-c", "uvicorn backend.server:app --host 0.0.0.0 --port ${PORT:-${MEDIAX_PORT:-7860}}"]
