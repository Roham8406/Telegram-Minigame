FROM node:20-alpine

WORKDIR /app

COPY package.json ./
RUN npm install --production

COPY public ./public
COPY src ./src

RUN mkdir -p /app/games

EXPOSE 3000
CMD ["npm", "start"]