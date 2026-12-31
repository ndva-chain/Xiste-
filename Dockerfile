FROM node:22-slim AS site
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY bin bin
COPY src src
COPY contracts contracts
COPY --from=site /app/dist dist
RUN mkdir /data && chown node /data
USER node
ENV NODE_ENV=production OBELISK_DB=/data/obelisk.db
EXPOSE 8787
HEALTHCHECK CMD node -e "fetch('http://localhost:'+(process.env.PORT||8787)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "bin/obelisk.js", "serve"]
