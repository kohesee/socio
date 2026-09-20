# syntax=docker/dockerfile:1

# ── AI pipeline service ───────────────────────────────────────────────────────
#
# scikit-learn for TF-IDF and NMF, PyTorch for part-of-speech tagging, served by
# FastAPI.
#
# CUDA, not CPU. The first version of this file installed the CPU wheels and
# justified it as easing deployment — a 200MB install against 2.5GB, and no
# dependency on the NVIDIA container toolkit. That reasoning was wrong, and the
# measurement says how wrong:
#
#     CPU torch in the container      bootstrap 375.6s
#     GPU on the host                 bootstrap ~100s
#
# Nearly four times slower, on a machine with an idle RTX 4060, to avoid an
# install step that Docker Desktop already handles. Convenience for whoever
# builds the image, paid for by everyone who runs it.
#
# The base is PyTorch's own CUDA runtime image rather than pip-installing the
# CUDA wheels into a slim base: it is a large image either way, and this one is
# widely cached and carries a CUDA runtime that matches the build.
#
# Hosts without an NVIDIA GPU: use docker-compose.cpu.yml, which overrides this
# service with the CPU build and drops the device reservation.

FROM pytorch/pytorch:2.5.1-cuda12.1-cudnn9-runtime AS base

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    TRANSFORMERS_VERBOSITY=error \
    # Keep the model cache on a known path so a volume can persist it between
    # rebuilds. Without this every rebuild re-downloads ~450MB.
    HF_HOME=/models

WORKDIR /app

# Dependencies first, so editing the source does not invalidate the layer that
# takes minutes to build.
COPY pipeline/requirements.txt pipeline/requirements-service.txt ./pipeline/

RUN pip install --no-cache-dir -r pipeline/requirements.txt \
 && pip install --no-cache-dir \
      --index-url https://download.pytorch.org/whl/cpu \
      torch \
 && pip install --no-cache-dir -r pipeline/requirements-service.txt

COPY pipeline/ ./pipeline/

# Bake the POS model into the image.
#
# Otherwise the first request after a fresh start downloads 450MB, which turns a
# cold start into a several-minute wait and makes the service unusable anywhere
# without network access — including, predictably, a demonstration.
RUN python -c "\
from transformers import AutoModelForTokenClassification, AutoTokenizer; \
m='vblagoje/bert-english-uncased-finetuned-pos'; \
AutoTokenizer.from_pretrained(m); \
AutoModelForTokenClassification.from_pretrained(m); \
print('POS model cached')"

EXPOSE 8000

# One worker. The model is several hundred megabytes resident and each uvicorn
# worker would load its own copy, so scaling out here costs memory linearly for
# a service that is called once per pipeline window.
CMD ["uvicorn", "pipeline.service:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
