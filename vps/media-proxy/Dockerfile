FROM node:24-alpine

WORKDIR /app

COPY package.json verify.mjs drive-stream.mjs server.mjs ./

RUN chown -R node:node /app
USER node

EXPOSE 4000

CMD ["node", "server.mjs"]
