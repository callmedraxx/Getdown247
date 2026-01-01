# Build stage
FROM node:20-slim AS builder

WORKDIR /usr/src/app

COPY package*.json ./
RUN npm ci

COPY tsconfig.json tsconfig.json
COPY src ./src
COPY test-angel-notifications.ts ./test-angel-notifications.ts
COPY data.json ./data.json

RUN npm run build


# Production stage with Puppeteer/Chrome support
FROM node:20-slim AS production

ENV NODE_ENV=production
# Configure Puppeteer to skip downloading Chrome during npm install
# We install it via apt instead for better control
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=false
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium

WORKDIR /usr/src/app

# Install Chrome/Chromium dependencies
# These are required for Puppeteer to run headless Chrome
RUN apt-get update && apt-get install -y \
    chromium \
    fonts-liberation \
    libasound2 \
    libatk-bridge2.0-0 \
    libatk1.0-0 \
    libatspi2.0-0 \
    libcups2 \
    libdbus-1-3 \
    libdrm2 \
    libgbm1 \
    libgtk-3-0 \
    libnspr4 \
    libnss3 \
    libx11-xcb1 \
    libxcomposite1 \
    libxdamage1 \
    libxfixes3 \
    libxkbcommon0 \
    libxrandr2 \
    xdg-utils \
    ca-certificates \
    --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*

# Create non-root user for security (Puppeteer runs better as non-root)
RUN groupadd -r pptruser && useradd -r -g pptruser -G audio,video pptruser \
    && mkdir -p /home/pptruser/Downloads \
    && chown -R pptruser:pptruser /home/pptruser

COPY package*.json ./
RUN npm ci --omit=dev

COPY --from=builder /usr/src/app/dist ./dist
COPY pm2.config.cjs ./pm2.config.cjs
COPY --from=builder /usr/src/app/test-angel-notifications.ts ./test-angel-notifications.ts
COPY --from=builder /usr/src/app/data.json ./data.json

# Set ownership of app directory
RUN chown -R pptruser:pptruser /usr/src/app

# Switch to non-root user
USER pptruser

EXPOSE 4500

CMD ["npm", "run", "start:pm2:runtime"]
