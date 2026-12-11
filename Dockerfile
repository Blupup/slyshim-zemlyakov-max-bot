FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY . .
RUN mkdir -p /app/exports /app/demo-files && chown -R node:node /app/exports /app/demo-files
USER node
CMD ["node","index.js"]
