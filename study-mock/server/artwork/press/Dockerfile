# Build from study-mock/server. The runtime needs no port, credentials or network.
FROM python:3.12-slim-bookworm
WORKDIR /app
COPY artwork/requirements.txt ./artwork/
COPY artwork/press/requirements.txt ./artwork/press/
ARG PIP_INDEX_URL=https://mirrors.aliyun.com/pypi/simple
RUN pip install --no-cache-dir -i ${PIP_INDEX_URL} -r artwork/press/requirements.txt
COPY artwork/upscale.py ./artwork/
COPY artwork/vendor/realesr-animevideov3-x4.param artwork/vendor/realesr-animevideov3-x4.bin ./artwork/vendor/
COPY artwork/press/ ./artwork/press/
ENV YX_PRESS_DIR=/press PYTHONDONTWRITEBYTECODE=1 OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1
USER 1000:1000
HEALTHCHECK --interval=10s --timeout=5s CMD ["python","artwork/press/worker.py","--health"]
ENTRYPOINT ["python","artwork/press/worker.py"]
