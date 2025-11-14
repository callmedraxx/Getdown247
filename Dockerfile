FROM node:20-alpine AS builder

WORKDIR /usr/src/app

COPY package*.json ./
RUN npm ci

COPY tsconfig.json tsconfig.json
COPY src ./src

RUN npm run build


FROM node:20-alpine AS production

ENV NODE_ENV=production

WORKDIR /usr/src/app

COPY package*.json ./
RUN npm ci --omit=dev

COPY --from=builder /usr/src/app/dist ./dist
COPY pm2.config.cjs ./pm2.config.cjs

EXPOSE 4500

CMD ["npm", "run", "start:pm2:runtime"]

