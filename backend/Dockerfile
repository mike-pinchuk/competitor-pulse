FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY migrations ./migrations
USER node
# Node.js 24 runs TypeScript directly, so there is no build step.
CMD ["node", "src/api.ts"]
