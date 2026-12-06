# Production image: the backend and the built frontend, served by one Express process.
# Development does not use this file, see docker-compose.dev.yaml

FROM node:24-slim AS build
WORKDIR /app

# Dependencies first, so editing the source does not reinstall them
COPY package.json package-lock.json ./
RUN npm ci
COPY src/frontend/package.json src/frontend/package-lock.json src/frontend/
RUN cd src/frontend && npm ci

COPY tsconfig.json tsconfig.build.json ./
COPY src src
# Builds dist/backend, dist/frontend and dist/static
RUN npm run build


FROM node:24-slim AS prod
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/dist dist
# Migrations are read from here when the server starts
COPY drizzle drizzle

# Receipt photos. A volume mounted here takes the ownership of this folder
RUN mkdir -p data/media && chown -R node:node data
USER node

EXPOSE 3000
CMD ["node", "dist/backend/index.js"]
