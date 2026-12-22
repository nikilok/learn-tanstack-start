FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8
WORKDIR /app

COPY package.json bun.lock ./
COPY packages/db/package.json packages/db/package.json
COPY packages/gemma/package.json packages/gemma/package.json
COPY packages/search-filters/package.json packages/search-filters/package.json
COPY packages/skyline/package.json packages/skyline/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/ch-stream/package.json apps/ch-stream/package.json
COPY apps/desktop/package.json apps/desktop/package.json

# Only this service and the db package: the web app's engine lives on a
# private registry this image holds no token for, and is never fetched.
RUN bun install --frozen-lockfile --filter @ss/ch-stream --filter @ss/db

COPY packages/db packages/db
COPY apps/ch-stream apps/ch-stream

USER bun
WORKDIR /app/apps/ch-stream
CMD ["bun", "src/index.ts"]
