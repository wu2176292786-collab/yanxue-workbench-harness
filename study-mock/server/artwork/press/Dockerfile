# Build from study-mock/server. The runtime needs no port, credentials or network.
FROM python:3.12-slim-bookworm
WORKDIR /app
COPY artwork/requirements.txt ./artwork/
COPY artwork/press/requirements.txt ./artwork/press/
# wheelhouse 预播种子（同主镜像实证：容器网络大文件拨号速，离线安装确定性优先）。
COPY artwork/wheelhouse/cp312/ /tmp/wheelhouse/
RUN pip install --no-cache-dir --no-index --find-links=/tmp/wheelhouse -r artwork/press/requirements.txt && rm -rf /tmp/wheelhouse
COPY artwork/upscale.py ./artwork/
COPY artwork/vendor/realesr-animevideov3-x4.param artwork/vendor/realesr-animevideov3-x4.bin ./artwork/vendor/
COPY artwork/press/ ./artwork/press/
ENV YX_PRESS_DIR=/press PYTHONDONTWRITEBYTECODE=1 OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1
ARG YX_REVISION=
LABEL org.opencontainers.image.revision="${YX_REVISION}"
USER 1000:1000
HEALTHCHECK --interval=10s --timeout=5s CMD ["python","artwork/press/worker.py","--health"]
ENTRYPOINT ["python","artwork/press/worker.py"]
