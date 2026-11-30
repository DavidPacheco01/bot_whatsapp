FROM node:20-alpine

RUN apk add --no-cache ffmpeg \
    && deluser node \
    && adduser -D -u 1000 user \
    && install -d -o user -g user /home/user/app

ENV NODE_ENV=production
WORKDIR /home/user/app

COPY --chown=user:user package.json package-lock.json ./
COPY --chown=user:user scripts ./scripts
RUN npm ci --omit=dev && npm cache clean --force

COPY --chown=user:user index.js ./
COPY --chown=user:user commands ./commands
COPY --chown=user:user src ./src
COPY --chown=user:user assets ./assets

USER user
EXPOSE 7860

CMD ["node", "--max-old-space-size=256", "index.js"]
