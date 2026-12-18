FROM node:24-alpine
WORKDIR /app
COPY package.json server.js ./
ENV PORT=4003
EXPOSE 4003
USER node
CMD ["node", "server.js"]
