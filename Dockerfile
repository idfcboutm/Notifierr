FROM node:24-alpine
WORKDIR /app
COPY package.json server.mjs ./
COPY lib ./lib/
COPY web ./web/
RUN mkdir data && chown node:node data
USER node
ENV HOST=0.0.0.0
EXPOSE 4862
CMD ["node", "server.mjs"]
