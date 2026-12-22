FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src src
COPY public public
ENV NODE_ENV=production
USER node
CMD ["node", "src/server.js"]
