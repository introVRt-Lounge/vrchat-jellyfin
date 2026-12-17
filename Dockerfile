FROM node:22-alpine3.19

LABEL maintainer="gurrrrrrett3 <gart@gart.sh>"
LABEL version="1.0"
LABEL description="a Jellyfin client for VRChat."

RUN apk add --no-cache python3 py3-pip ffmpeg \
    && pip3 install --break-system-packages --no-cache-dir "yt-dlp[default]"

WORKDIR /app

COPY package.json /app/package.json
COPY package-lock.json /app/package-lock.json
COPY . /app

RUN npm install
RUN npm run build

# Prod must not use nodemon: JSON stores under /data (and similar) rewrite on
# boot and would restart-loop the process. Local compose can override to start:docker.
CMD ["npm", "start"]

# docker build -t vrchat-jellyfin .