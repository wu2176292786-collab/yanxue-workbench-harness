FROM python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64 AS runtime
RUN sed -i "s|http://deb.debian.org|https://deb.debian.org|g" /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::Retries=4 update \
    && apt-get -o Acquire::Retries=4 install -y --no-install-recommends libreoffice-writer fonts-noto-cjk fontconfig && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY layout/requirements-amd64.lock /app/layout/requirements-amd64.lock
RUN --network=none --mount=type=bind,from=a5_wheels,target=/wheels,readonly pip install --no-index --find-links=/wheels --require-hashes --no-cache-dir -r /app/layout/requirements-amd64.lock
COPY layout/booklet.py layout/render.py /app/layout/
COPY fonts.sha256 /app/fonts.sha256
RUN --network=none --mount=type=bind,from=a5_fonts,target=/font-source,readonly \
    cd /font-source && sha256sum -c /app/fonts.sha256 \
    && rm -f /usr/share/fonts/opentype/noto/Noto*CJK-*.ttc \
    && install -m 0644 NotoSansCJKsc-Regular.otf NotoSansCJKsc-Bold.otf /usr/share/fonts/opentype/noto/ \
    && install -D -m 0644 LICENSE /usr/share/doc/student-a5-renderer/noto-cjk-LICENSE \
    && fc-cache -f
COPY worker.py /app/worker.py
ENV HOME=/tmp
ARG YX_REVISION=
LABEL org.opencontainers.image.revision="${YX_REVISION}"
USER 65532:65532
ENTRYPOINT ["python3", "-I", "-B", "/app/layout/render.py"]
