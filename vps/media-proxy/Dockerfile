FROM node:24-alpine

WORKDIR /app

COPY package.json verify.mjs google-auth.mjs drive-stream.mjs youtube-upload.mjs server.mjs ./

RUN chown -R node:node /app
USER node

EXPOSE 4000

CMD ["node", "server.mjs"]
