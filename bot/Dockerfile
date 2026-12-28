FROM node:22-alpine
RUN apk add --no-cache postgresql-client
ENV NODE_ENV=production
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY src ./src
COPY migrations ./migrations
USER node
EXPOSE 3000
CMD ["node","src/index.js"]
