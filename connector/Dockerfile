FROM node:22-alpine
WORKDIR /app
COPY relay.mjs .
COPY phone ./phone
USER node
EXPOSE 8787
CMD ["node", "relay.mjs"]
