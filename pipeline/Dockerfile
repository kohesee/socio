# syntax=docker/dockerfile:1

# ── AI pipeline service ───────────────────────────────────────────────────────
#
# PyTorch for the document encoder (topics) and part-of-speech tagging,
# scikit-learn for the rest, served by FastAPI.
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
# PyTorch 2.6 at least: current transformers refuses to load models under
# anything older, and torch < 2.6 can execute code from a pickled checkpoint on
# load (CVE-2025-32434). 2.5.1 kept working only while a cached layer held an
# older transformers.
#
# Hosts without an NVIDIA GPU: use docker-compose.cpu.yml, which overrides this
# service with the CPU build and drops the device reservation.

FROM pytorch/pytorch:2.6.0-cuda12.4-cudnn9-runtime AS base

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

# No torch install: the base image's CUDA build is the one to use. This line
# used to install torch from the CPU wheel index, and kept the GPU only because
# pip saw torch already satisfied and skipped it.
RUN pip install --no-cache-dir -r pipeline/requirements.txt \
 && pip install --no-cache-dir -r pipeline/requirements-service.txt

# Bake the models into the image.
#
# Otherwise the first start downloads 2.7GB, which turns a
# cold start into a several-minute wait and makes the service unusable anywhere
# without network access — including, predictably, a demonstration.
RUN python -c "\
from transformers import AutoModelForTokenClassification, AutoTokenizer; \
m='vblagoje/bert-english-uncased-finetuned-pos'; \
AutoTokenizer.from_pretrained(m); \
AutoModelForTokenClassification.from_pretrained(m); \
print('POS model cached')"

# And the document encoder the topic model runs on (~2.2GB, safetensors).
RUN python -c "\
from transformers import AutoModel, AutoTokenizer; \
m='intfloat/multilingual-e5-large'; \
AutoTokenizer.from_pretrained(m); \
AutoModel.from_pretrained(m, use_safetensors=True); \
print('encoder cached')"

# Source last. Above the model layers, any edit to the Python code invalidated
# them and the next build re-downloaded 2.7GB of models it already had.
COPY pipeline/ ./pipeline/

EXPOSE 8000

# One worker. The model is several hundred megabytes resident and each uvicorn
# worker would load its own copy, so scaling out here costs memory linearly for
# a service that is called once per pipeline window.
CMD ["uvicorn", "pipeline.service:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
