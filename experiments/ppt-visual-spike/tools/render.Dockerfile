# 渲染验证容器：镜像内字体与映射对齐生产 harness 镜像（deploy/images/harness）
#   宋体/黑体/微软雅黑 → Noto Serif/Sans CJK SC，Times New Roman/Arial → Liberation
FROM debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      libreoffice-impress libreoffice-core \
      fontconfig fonts-noto-cjk fonts-liberation \
      poppler-utils \
 && rm -rf /var/lib/apt/lists/*

COPY fonts.conf /etc/fonts/conf.d/99-yx-cjk.conf
RUN fc-cache -f && fc-match '微软雅黑' && fc-match 'Microsoft YaHei' && fc-match '黑体'

WORKDIR /work
ENTRYPOINT ["soffice"]
