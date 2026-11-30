FROM node:22-alpine AS dashboard

WORKDIR /build/dashboard
COPY dashboard/package.json dashboard/package-lock.json ./
RUN npm ci
COPY dashboard/index.html dashboard/tsconfig.json dashboard/vite.config.ts ./
COPY dashboard/public ./public
COPY dashboard/src ./src
RUN VITE_SUPABASE_URL= VITE_SUPABASE_ANON_KEY= npm run build:ha

FROM ghcr.io/home-assistant/base:latest

ARG BUILD_ARCH="local"
ARG BUILD_VERSION="dev"

LABEL \
    io.hass.arch="${BUILD_ARCH}" \
    io.hass.type="app" \
    io.hass.version="${BUILD_VERSION}"

RUN apk add --no-cache \
    python3 \
    py3-pip

WORKDIR /tmp/solaroid
COPY addon/pyproject.toml .
COPY addon/src ./src

RUN pip install --break-system-packages --no-cache-dir .
WORKDIR /

COPY --from=dashboard /build/dashboard/dist /opt/solaroid-dashboard
COPY --chmod=755 addon/run.sh /

CMD ["/run.sh"]
