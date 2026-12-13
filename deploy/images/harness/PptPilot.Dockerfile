# Thin overlay for a workbench image that already includes study-deck-studio.
# Do not use it as the default instance image.
ARG BASE_IMAGE
FROM ${BASE_IMAGE}
ARG PPT_PILOT_TENANT

ENV YX_PPT_SHOWCASE_MODE=live \
    YX_PPT_SHOWCASE_TENANT=${PPT_PILOT_TENANT} \
    YX_PPT_BATCH_ENABLED=1 \
    YX_PPT_SOFFICE=office-kit \
    YX_PPT_HOST_RUNTIME=/opt/harness/runtime

# Validate the exact runtime dependencies without network, credentials or image generation.
RUN node -e 'const fs=require("node:fs"),p="/opt/harness/deploy/profiles/study-lite"; \
  if(!/^t_[A-Za-z0-9_-]{3,126}$/.test(process.env.YX_PPT_SHOWCASE_TENANT||""))throw Error("PPT_PILOT_TENANT must name one tenant"); \
  const profile=require(p+"/package.json"); \
  if(!profile.dsh?.profile?.bundles?.includes("dsh-study-deck-studio"))throw Error("PPT bundle missing from base profile"); \
  fs.accessSync(p+"/node_modules/dsh-study-deck-studio/lib/index.js",fs.constants.R_OK); \
  require.resolve("@deepseek-ai/libreoffice-kit/cli",{paths:[process.env.YX_PPT_HOST_RUNTIME]});'
